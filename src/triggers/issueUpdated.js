// Backup verification path: when a work item moves into a Done-category status without a passing
// Ghostline verdict (e.g. the workflow has no Ghostline gate yet, or it was exempted), verify the
// latest AFTER photo so the result still shows up on the issue, in JQL and in audits.
// When no verification is queued (already decided / this photo already judged), the closed work
// item's photos are still hashed into the photo index (no AI) so recurrence detection can match a
// later ticket's BEFORE photo against this "fixed" AFTER photo.
import { GATE_ALLOWED_STATUSES, STATUS } from '../contracts.js';
import { getIssue, getState, setState, removeLabels, requestJiraRaw, route } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { getJob } from '../store/kvs.js';
import { enqueueVerify } from '../jobs/enqueue.js';
import { takeVerifyLock, releaseVerifyLock } from '../store/verifyLock.js';
import { jobInFlight } from './issueCreated.js';
import { indexClosedIssueWithin } from '../jobs/recurrenceSweep.js';
import { retractEvidence } from '../graph/publish.js';
import { deleteExemptGrant } from '../security/exemptGrant.js';

/** Most time the trigger spends hashing a closed work item's photos. */
export const INDEX_ON_CLOSE_MS = 20 * 1000;
/**
 * The trigger's own budget: the Forge function default (25 s; manifest sets no timeoutSeconds for
 * on-issue-updated) minus a margin. Hashing gets what is left of it after the Jira reads.
 */
export const TRIGGER_BUDGET_MS = 22 * 1000;
/** LABELS.VERIFIED in jobs/effects.js. Kept as a literal so the trigger doesn't load the effects module. */
export const VERIFIED_LABEL = 'ghostline-verified';
/** EXEMPT_LABEL in validator/doneGate.js, a literal for the same reason. */
const EXEMPT_LABEL = 'ghostline-exempt';

/** The status change item of an updated:issue changelog, if any. */
export function statusChange(event) {
  const items = event?.changelog?.items || [];
  return items.find((i) => i && (i.field === 'status' || i.fieldId === 'status')) || null;
}

/** Status category key ('new' | 'indeterminate' | 'done') of a status id, or null. */
async function statusCategoryOf(statusId) {
  if (statusId == null || statusId === '') return null;
  const res = await requestJiraRaw(route`/rest/api/3/status/${String(statusId)}`, { headers: { Accept: 'application/json' } });
  if (!res?.ok) return null;
  const body = await res.json().catch(() => null);
  return body?.statusCategory?.key ?? null;
}

/**
 * Security review: a work item moved OUT of Done (reopened) must not go back to Done on the old
 * verdict. A passing status is reset to `baselined` and `reopenedAt` is stamped, so the gate blocks
 * until a NEW after photo (taken after the reopen) is verified (see assertMayVerify in the panel).
 */
export async function reopenIfNeeded(ref, change, issueId = null) {
  const state = await getState(ref);
  if (!state || !GATE_ALLOWED_STATUSES.includes(state.status)) return { enqueued: false, reason: 'not-done' };
  if ((await statusCategoryOf(change?.from)) !== 'done') return { enqueued: false, reason: 'not-done' };
  const reopenedAt = new Date().toISOString();
  const status = state.baseline?.before?.attachmentId ? STATUS.BASELINED : STATUS.NONE;
  await setState(ref, { status, priorStatus: null, reopenedAt });
  // The label still says "verified" for a result that no longer counts: take it off. Best effort.
  try {
    await removeLabels(ref, [VERIFIED_LABEL]);
  } catch (e) {
    console.warn(`[ghostline] reopen: could not remove ${VERIFIED_LABEL} from ${ref}: ${e?.message || e}`);
  }
  // The Teamwork Graph document still says the old result: take it down. Never throws.
  await retractEvidence({ id: issueId ?? ref, key: ref });
  return { enqueued: false, reason: 'reopened', issueKey: ref };
}

/** True when the changelog took the exempt label off the work item. */
export function removedExemptLabel(event, label = EXEMPT_LABEL) {
  const words = (v) => String(v ?? '').split(/\s+/).filter(Boolean);
  return (event?.changelog?.items || []).some((i) => (i?.field === 'labels' || i?.fieldId === 'labels') && words(i.fromString).includes(label) && !words(i.toString).includes(label));
}

/** @returns {Promise<{enqueued:boolean, reason:string, issueKey?:string}>} never throws */
export async function onIssueUpdated(event) {
  const startedAt = Date.now();
  try {
    // The app's grant for the exempt label dies with the label, so a later add by anyone starts from no record (#490).
    if (event?.issue?.id != null && removedExemptLabel(event)) await deleteExemptGrant(event.issue.id).catch((e) => console.warn(`[ghostline] exempt record not removed: ${e?.message || e}`));
    const change = statusChange(event);
    if (!change) return { enqueued: false, reason: 'no-status-change' };
    const ref = event?.issue?.key || event?.issue?.id;
    if (!ref) return { enqueued: false, reason: 'no-issue' };

    // The event's own fields may be partial; confirm the category from Jira.
    let category = event?.issue?.fields?.status?.statusCategory?.key;
    let issue = null;
    if (!category || category === 'done') {
      // `labels`: indexClosedIssue skips live-check work items.
      issue = await getIssue(ref, ['status', 'attachment', 'reporter', 'created', 'labels']);
      if (!issue) return { enqueued: false, reason: 'issue-not-found' };
      category = issue.fields?.status?.statusCategory?.key;
    }
    if (category !== 'done') return reopenIfNeeded(ref, change, issue?.id ?? event?.issue?.id ?? null);
    const issueKey = issue?.key || ref;

    const [state, job] = await Promise.all([getState(issueKey), getJob(issueKey).catch(() => null)]);
    // No verification will (re)index this work item's photos: hash them now. Never throws.
    const indexedThen = async (res) => {
      const ms = Math.max(0, Math.min(INDEX_ON_CLOSE_MS, TRIGGER_BUDGET_MS - (Date.now() - startedAt)));
      return { ...res, index: ms > 0 ? await indexClosedIssueWithin(ms, { issueKey, issue, state }) : { issueKey, indexed: [], skipped: 'timeout' } };
    };
    if (state && (GATE_ALLOWED_STATUSES.includes(state.status) || state.status === STATUS.OVERRIDDEN_FAIL)) {
      return indexedThen({ enqueued: false, reason: 'already-decided', issueKey });
    }
    if (state?.status === STATUS.VERIFYING || jobInFlight(job)) return { enqueued: false, reason: 'job-in-flight', issueKey };

    const { before, after } = classifyPhotos({
      attachments: listImageAttachments(issue),
      reporterAccountId: issue.fields?.reporter?.accountId ?? null,
      issueCreated: issue.fields?.created ?? null,
    });
    // Nothing to verify, but a Done work item's AFTER photo alone is enough to be a recurrence source.
    if (!before || !after) return after ? indexedThen({ enqueued: false, reason: 'no-photo-pair', issueKey }) : { enqueued: false, reason: 'no-photo-pair', issueKey };
    // Already judged this exact photo (fail/uncertain): don't re-run the model on every transition.
    if (state?.verdict?.after?.attachmentId && String(state.verdict.after.attachmentId) === String(after.id)) {
      return indexedThen({ enqueued: false, reason: 'already-verified-this-photo', issueKey });
    }

    // A panel request (or a second event) queuing this same check right now: leave it to that one.
    const { held, lock } = await takeVerifyLock(issueKey, after.id);
    if (held) return { enqueued: false, reason: 'job-in-flight', issueKey };
    try {
      await enqueueVerify(issueKey, { mode: 'live', afterAttachmentId: after.id, ...(lock ? { lock } : {}) });
    } catch (e) {
      await releaseVerifyLock(issueKey, after.id, lock);
      throw e;
    }
    return { enqueued: true, reason: 'verify-queued', issueKey };
  } catch (e) {
    console.error(`[ghostline] onIssueUpdated failed: ${e?.message || e}`);
    return { enqueued: false, reason: `error: ${e?.message || e}` };
  }
}
