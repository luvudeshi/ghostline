// Backup verification path: when a work item moves into a Done-category status without a passing
// Ghostline verdict (e.g. the workflow has no Ghostline gate yet, or it was exempted), verify the
// latest AFTER photo so the result still shows up on the issue, in JQL and in audits.
// When no verification is queued (already decided / this photo already judged), the closed work
// item's photos are still hashed into the photo index (no AI) so recurrence detection can match a
// later ticket's BEFORE photo against this "fixed" AFTER photo.
import { GATE_ALLOWED_STATUSES, STATUS } from '../contracts.js';
import { getIssue, getState } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { getJob } from '../store/kvs.js';
import { enqueueVerify } from '../jobs/enqueue.js';
import { jobInFlight } from './issueCreated.js';
import { indexClosedIssueWithin } from '../jobs/recurrenceSweep.js';

/** Time the trigger spends hashing a closed work item's photos (the trigger itself has 55s). */
export const INDEX_ON_CLOSE_MS = 20 * 1000;

/** The status change item of an updated:issue changelog, if any. */
export function statusChange(event) {
  const items = event?.changelog?.items || [];
  return items.find((i) => i && (i.field === 'status' || i.fieldId === 'status')) || null;
}

/** @returns {Promise<{enqueued:boolean, reason:string, issueKey?:string}>} never throws */
export async function onIssueUpdated(event) {
  try {
    const change = statusChange(event);
    if (!change) return { enqueued: false, reason: 'no-status-change' };
    const ref = event?.issue?.key || event?.issue?.id;
    if (!ref) return { enqueued: false, reason: 'no-issue' };

    // The event's own fields may be partial; confirm the category from Jira.
    let category = event?.issue?.fields?.status?.statusCategory?.key;
    let issue = null;
    if (!category || category === 'done') {
      issue = await getIssue(ref, ['status', 'attachment', 'reporter', 'created']);
      if (!issue) return { enqueued: false, reason: 'issue-not-found' };
      category = issue.fields?.status?.statusCategory?.key;
    }
    if (category !== 'done') return { enqueued: false, reason: 'not-done' };
    const issueKey = issue?.key || ref;

    const [state, job] = await Promise.all([getState(issueKey), getJob(issueKey).catch(() => null)]);
    // No verification will (re)index this work item's photos: hash them now. Never throws.
    const indexedThen = async (res) => ({ ...res, index: await indexClosedIssueWithin(INDEX_ON_CLOSE_MS, { issueKey, issue, state }) });
    if (state && (GATE_ALLOWED_STATUSES.includes(state.status) || state.status === STATUS.OVERRIDDEN_FAIL)) {
      return indexedThen({ enqueued: false, reason: 'already-decided', issueKey });
    }
    if (state?.status === STATUS.VERIFYING || jobInFlight(job)) return { enqueued: false, reason: 'job-in-flight', issueKey };

    const { before, after } = classifyPhotos({
      attachments: listImageAttachments(issue),
      reporterAccountId: issue.fields?.reporter?.accountId ?? null,
      issueCreated: issue.fields?.created ?? null,
    });
    if (!before || !after) return { enqueued: false, reason: 'no-photo-pair', issueKey };
    // Already judged this exact photo (fail/uncertain): don't re-run the model on every transition.
    if (state?.verdict?.after?.attachmentId && String(state.verdict.after.attachmentId) === String(after.id)) {
      return indexedThen({ enqueued: false, reason: 'already-verified-this-photo', issueKey });
    }

    await enqueueVerify(issueKey, { mode: 'live', afterAttachmentId: after.id });
    return { enqueued: true, reason: 'verify-queued', issueKey };
  } catch (e) {
    console.error(`[ghostline] onIssueUpdated failed: ${e?.message || e}`);
    return { enqueued: false, reason: `error: ${e?.message || e}` };
  }
}
