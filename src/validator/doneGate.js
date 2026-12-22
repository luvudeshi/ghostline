// Ghostline proof-of-fix workflow validator (jira:workflowValidator) and status lozenge
// (jira:issueContext dynamicProperties).
//
// The gate lets a transition through when:
//   1. Ghostline's verdict for the work item is PASS or a reviewer override PASS
//      (GATE_ALLOWED_STATUSES), and the verified AFTER photo is still attached
//      (a reviewer override is accepted on its own); or
//   2. the work item carries the label `ghostline-exempt` — an explicit, auditable escape hatch
//      for emergencies or work that cannot be photographed (visible on the issue and in JQL:
//      `labels = ghostline-exempt`). It counts only when a project admin or Jira admin added it
//      (checked as the app, #490), and never when the person whose fix is judged added it.
// Anything else is blocked with a message that tells the technician what to do next.
// The gate is read-only and fast: one issue fetch, one property read and one KVS read, in parallel
// (plus one KVS seal read for an uncertain verdict under the allow policy, one issue-history read when
// the exempt label is used, or when a passing work item has no seal
// under its current key because it was moved from another project).
// On any internal error, or past GATE_DEADLINE_MS, it fails CLOSED with a clear message.
import { STATUS, GATE_ALLOWED_STATUSES } from '../contracts.js';
import { getIssue, getState, requestJiraRaw, route } from '../pipeline/jira.js';
import { getJob } from '../store/kvs.js';
import { isStaleVerifying, jobIsInFlight, JOB_STALE_MS } from '../jobs/status.js';
import { getSettings, applyGatePolicy, UNCERTAIN_POLICY } from '../settings.js';
import { readStateSeal, sealMatches } from '../security/stateSeal.js';
import { capturerOf } from '../security/capturer.js';
import { readExemptGrant } from '../security/exemptGrant.js';

export const EXEMPT_LABEL = 'ghostline-exempt';
const GATE_FIELDS = ['labels', 'attachment', 'assignee', 'creator'];
const MAX_MESSAGE = 300;
const STALE_VERIFY_MESSAGE =
  "Ghostline: Done is blocked because the last verification didn't finish. Open the Ghostline panel and select Verify fix again.";

const UNSEALED_MESSAGE =
  "Ghostline: Done is blocked because Ghostline couldn't confirm this work item's verification record. Open the Ghostline panel and verify the fix again.";

/** Job freshness and stuck-'verifying' detection are shared with the panel and the review queue. */
const jobInFlight = (job, now) => jobIsInFlight(job, now, JOB_STALE_MS);

const clip = (s) => (s.length > MAX_MESSAGE ? `${s.slice(0, MAX_MESSAGE - 1)}…` : s);
/** A verdict reason as a sentence: capitalized, ending in a period. */
const sentence = (s) => {
  const t = typeof s === 'string' ? s.trim() : '';
  if (!t) return '';
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
};

/**
 * Pure decision function (exported for tests).
 * @param {{state:object|null, labels?:string[], attachmentIds?:string[], job?:object|null, now?:number}} input
 * @returns {{result:boolean, errorMessage?:string}}
 */
export function decideGate({ state, labels = [], attachmentIds = [], job = null, now = Date.now() }) {
  if (labels.includes(EXEMPT_LABEL)) return { result: true };

  const status = state?.status || STATUS.NONE;
  const verdict = state?.verdict || null;
  const ids = new Set(attachmentIds.map(String));

  if (GATE_ALLOWED_STATUSES.includes(status)) {
    const afterId = verdict?.after?.attachmentId;
    // A reviewer override with no recorded AFTER photo stands on its own; otherwise the photo the
    // decision was about (model or reviewer) must still be attached.
    if (status === STATUS.OVERRIDDEN_PASS && !afterId) return { result: true };
    if (afterId && ids.has(String(afterId))) return { result: true };
    return {
      result: false,
      errorMessage: clip(
        'Ghostline: Done is blocked because the verified after photo was removed from this work item. Open the Ghostline panel to capture a new after photo.',
      ),
    };
  }

  if (isStaleVerifying(state, job, now)) {
    return { result: false, errorMessage: STALE_VERIFY_MESSAGE };
  }

  if (status === STATUS.VERIFYING || jobInFlight(job, now)) {
    // A queued baseline job is still reading the before photo: there is no fix to verify yet.
    if (status !== STATUS.VERIFYING && job?.kind === 'baseline') {
      return {
        result: false,
        errorMessage: 'Ghostline: Done is blocked while Ghostline checks the before photo, which usually takes under a minute. Try again shortly.',
      };
    }
    return {
      result: false,
      errorMessage: 'Ghostline: Done is blocked while Ghostline verifies the fix, which usually takes under a minute. Try again shortly.',
    };
  }

  switch (status) {
    case STATUS.FAIL: {
      const reason = sentence(verdict?.reasons?.find(Boolean));
      return {
        result: false,
        errorMessage: clip(
          `Ghostline: Done is blocked because the after photo doesn't show the fix yet.${reason ? ` ${reason}` : ''} Open the Ghostline panel to capture a new after photo.`,
        ),
      };
    }
    case STATUS.UNCERTAIN: {
      return {
        result: false,
        errorMessage: 'Ghostline: Done is blocked because the fix is waiting for a reviewer. It is in the review queue on the Ghostline audit page.',
      };
    }
    case STATUS.OVERRIDDEN_FAIL: {
      const note = state?.review?.note ? `: "${state.review.note}"` : '';
      return {
        result: false,
        errorMessage: clip(`Ghostline: Done is blocked because a reviewer rejected the fix${note}. Once the repair is done, open the Ghostline panel to capture a new after photo.`),
      };
    }
    case STATUS.BASELINED:
      return {
        result: false,
        errorMessage:
          // True whether or not an after photo is attached: one added with Jira's attach button is not
          // verified until someone selects Verify attached photo in the panel.
          'Ghostline: Done is blocked because no after photo has been verified yet. Open the Ghostline panel to capture an after photo of the repair, or to verify one that is already attached.',
      };
    default:
      return {
        result: false,
        errorMessage:
          'Ghostline: Done is blocked because there is no before photo yet. Attach a photo of the problem, then capture an after photo of the repair in the Ghostline panel.',
      };
  }
}

/** Issue key/id from a validator or issueContext payload (shapes differ slightly by module). */
export function issueRefOf(payload) {
  const p = payload || {};
  const issue = p.issue || p.extension?.issue || p.context?.extension?.issue || p.context?.issue || {};
  return issue.key || (issue.id != null ? String(issue.id) : null);
}

const selfExemptMessage = (label) =>
  clip(`Ghostline: Done is blocked because the "${label}" label was added by the person whose fix is being checked. Ask a project admin or Jira admin to add it, or capture an after photo in the Ghostline panel.`);

const notAdminMessage = (label) =>
  clip(`Ghostline: Done is blocked because the "${label}" label only works when a project admin or Jira admin adds it. Ask one of them to add it, or capture an after photo in the Ghostline panel.`);

const adderUnconfirmedMessage = (label) =>
  clip(`Ghostline: Done is blocked because Ghostline couldn't confirm that a project admin or Jira admin added the "${label}" label. Try again in a moment, or capture an after photo in the Ghostline panel.`);

/**
 * Whether `accountId` holds ADMINISTER_PROJECTS on the work item's project or the global ADMINISTER
 * permission: 'admin', 'non-admin' (Jira answered and neither is held), or 'unknown' (no account, an error,
 * a non-OK answer or an unexpected shape: Jira did not say). Asked as the app (the validator has no user),
 * through Jira's bulk permission check for that account. Only 'admin' lets the label through.
 * @returns {Promise<'admin'|'non-admin'|'unknown'>}
 */
export async function isExemptAdmin(accountId, issueId) {
  const id = Number(issueId);
  if (!accountId || !Number.isInteger(id)) return 'unknown';
  try {
    const res = await requestJiraRaw(route`/rest/api/3/permissions/check`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId,
        globalPermissions: ['ADMINISTER'],
        projectPermissions: [{ permissions: ['ADMINISTER_PROJECTS'], issues: [id] }],
      }),
    });
    if (!res?.ok) return 'unknown';
    const body = await res.json();
    const global = body?.globalPermissions;
    const project = body?.projectPermissions;
    if (Array.isArray(global) && global.includes('ADMINISTER')) return 'admin';
    if (Array.isArray(project) && project.some((p) => p?.permission === 'ADMINISTER_PROJECTS' && (p?.issues ?? []).map(Number).includes(id))) return 'admin';
    return Array.isArray(global) && Array.isArray(project) ? 'non-admin' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Older history pages the self-exempt check reads looking for who added the label, after the newest one. */
export const EXEMPT_HISTORY_EXTRA_PAGES = 5;

/**
 * The work item's history, read for the self-exempt check: `addedBy` is the account id of whoever last
 * added `label` (or null), and `assignees` holds every account id that was assigned or unassigned in the
 * latest 100 changes, so stepping off the work item before adding the label does not hide whose fix it
 * is. `addedByApp` is true when Jira names an app account as the adder. The newest 100 entries are read first; when the label was not added in them, older pages are read
 * back to the first entry (at most EXEMPT_HISTORY_EXTRA_PAGES more). `complete` is true when every entry
 * was read, so a null `addedBy` then means the label was set when the work item was created.
 * Null when the history can't be read.
 * @returns {Promise<{addedBy:string|null, assignees:Set<string>, complete:boolean}|null>}
 */
export async function exemptLabelHistory(issueKey, label) {
  const page = async (startAt) => {
    const res = await requestJiraRaw(route`/rest/api/3/issue/${issueKey}/changelog?startAt=${String(startAt)}&maxResults=${'100'}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res?.ok) return null;
    return res.json();
  };
  const first = await page(0);
  if (!first) return null;
  const words = (s) => String(s ?? '').split(/\s+/).filter(Boolean);
  const isField = (i, name) => i?.field === name || i?.fieldId === name;
  const adder = (body) => {
    for (const h of [...(body?.values ?? [])].reverse()) {
      if ((h?.items ?? []).some((i) => isField(i, 'labels') && words(i.toString).includes(label) && !words(i.fromString).includes(label))) {
        return { id: h?.author?.accountId ?? null, app: h?.author?.accountType === 'app', at: h?.created ?? null };
      }
    }
    return null;
  };
  const total = Number(first.total);
  const long = Number.isFinite(total) && total > (first.values?.length ?? 0);
  let start = long ? Math.max(0, total - 100) : 0;
  const newest = long ? await page(start) : first;
  const assignees = new Set();
  for (const h of (newest ?? first).values ?? []) {
    for (const i of h?.items ?? []) {
      if (!isField(i, 'assignee')) continue;
      for (const id of [i.from, i.to]) if (id) assignees.add(String(id));
    }
  }
  if (!newest) {
    const a = adder(first);
    return { addedBy: a?.id ?? null, addedByApp: a?.app ?? false, addedAt: a?.at ?? null, assignees, complete: false };
  }
  let found = adder(newest);
  // Older pages, newest first, until the label's add is found or the first page (already read) is reached.
  let complete = start === 0;
  for (let extra = 0; found == null && !complete && extra < EXEMPT_HISTORY_EXTRA_PAGES; extra++) {
    start = Math.max(0, start - 100);
    const body = start === 0 ? first : await page(start);
    if (!body) break;
    found = adder(body);
    complete = start === 0;
  }
  return { addedBy: found?.id ?? null, addedByApp: found?.app ?? false, addedAt: found?.at ?? null, assignees, complete };
}

/** Old keys whose seal the gate looks up (a work item is rarely moved more than once or twice). */
const MAX_PREVIOUS_KEYS = 5;

/**
 * Keys the work item had before it was moved to another project, newest first, from its latest 100
 * history entries, at most MAX_PREVIOUS_KEYS (Jira records each move as a "Key" change and keeps the old key as an alias).
 * `{ keys, complete }`: `complete` is false when the history, or the newest page of a long one, could
 * not be read, so a move may be missing from `keys`.
 */
async function readPreviousKeys(issueKey) {
  const page = async (startAt) => {
    const res = await requestJiraRaw(route`/rest/api/3/issue/${issueKey}/changelog?startAt=${String(startAt)}&maxResults=${'100'}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res?.ok) return null;
    return res.json();
  };
  let body = await page(0);
  if (!body) return { keys: [], complete: false };
  let complete = true;
  const total = Number(body.total);
  if (Number.isFinite(total) && total > (body.values?.length ?? 0)) {
    const newest = await page(Math.max(0, total - 100));
    if (newest) body = newest;
    else complete = false;
  }
  const keys = [];
  for (const h of [...(body.values ?? [])].reverse()) {
    for (const i of h?.items ?? []) {
      // Only Jira's own Key change: a custom field named "Key" (fieldtype "custom") is user-editable
      // and must never make the gate borrow another work item's seal.
      const isKey = i?.fieldId === 'issuekey' || (i?.fieldtype === 'jira' && String(i?.field ?? '').toLowerCase() === 'key');
      const from = isKey ? String(i?.fromString ?? '').trim().toUpperCase() : '';
      if (from && from !== String(issueKey).toUpperCase() && !keys.includes(from)) keys.push(from);
    }
  }
  return { keys: keys.slice(0, MAX_PREVIOUS_KEYS), complete };
}

/** The earlier keys alone (readPreviousKeys). Empty when the history can't be read. */
export async function previousIssueKeys(issueKey) {
  return (await readPreviousKeys(issueKey)).keys;
}

/**
 * The app's seal under a key the work item had before it was moved to another project: the newest
 * earlier key that holds one. The seal is stored per key, so a work item verified and then moved (new
 * key) finds it under the key it had when the app last wrote its state. For a caller that found no seal
 * under the current key: the Done gate below, and the Rovo and MCP answers (src/rovo/trust.js), so both
 * judge a moved work item by the same seal.
 * `{ seal, unread }`: `unread` is true when the answer is not settled, because the history was not read
 * in full, or the seal of an earlier key could not be read and no newer key holds one. The gate takes
 * `seal` as it is (no seal blocks Done either way); an answer that would call the record "changed" must
 * say "could not be checked" when `unread` is set. One Jira history read (two for a history over 100
 * entries) and one KVS read per earlier key. Never throws.
 */
export async function sealUnderPreviousKeys(issueKey) {
  let found;
  try {
    found = await readPreviousKeys(issueKey);
  } catch {
    return { seal: null, unread: true };
  }
  const seals = await Promise.all(found.keys.map((k) => readStateSeal(k).then((seal) => ({ seal }), () => ({ failed: true }))));
  const at = seals.findIndex((s) => s.seal);
  const newer = at < 0 ? seals : seals.slice(0, at);
  return { seal: at < 0 ? null : seals[at].seal, unread: !found.complete || newer.some((s) => s.failed) };
}

/** The app's seal for the work item, under its current key or, after a move, an earlier one. */
async function readSealFollowingMoves(issueKey) {
  const seal = await readStateSeal(issueKey);
  if (seal) return seal;
  return (await sealUnderPreviousKeys(issueKey)).seal;
}

/** Account id of whoever last added `label` to the work item (issue history), or null. */
export async function exemptLabelAddedBy(issueKey, label) {
  return (await exemptLabelHistory(issueKey, label))?.addedBy ?? null;
}

/**
 * The gate answers within this time even when Jira rate limits the app (each rate-limited request
 * waits up to 3 s before a retry), so a slow check blocks with a clear message instead of running
 * into the validator's own (undocumented) timeout.
 */
export const GATE_DEADLINE_MS = 12000;
const DEADLINE_MESSAGE =
  "Ghostline: Done is blocked because Jira is busy and Ghostline couldn't finish checking the after photo. Try again in a moment.";

/** Workflow validator handler. Returns {result, errorMessage}. Fails closed, also on its deadline. */
export async function doneGate(payload) {
  const ref = issueRefOf(payload);
  if (!ref) {
    return { result: false, errorMessage: "Ghostline: Done is blocked because Ghostline couldn't tell which work item this is. Try again." };
  }
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.error(`[ghostline] done gate for ${ref} ran past ${GATE_DEADLINE_MS} ms; blocking`);
      resolve({ result: false, errorMessage: DEADLINE_MESSAGE });
    }, GATE_DEADLINE_MS);
  });
  return Promise.race([checkGate(ref), timedOut]).finally(() => clearTimeout(timer));
}

async function checkGate(ref) {
  try {
    const [issue, state, job, settings] = await Promise.all([
      getIssue(ref, GATE_FIELDS),
      getState(ref),
      getJob(ref).catch(() => null), // job status only refines the message
      getSettings().catch(() => null), // admin settings (src/settings.js); null keeps default behaviour
    ]);
    if (!issue) {
      return { result: false, errorMessage: "Ghostline: Done is blocked because Ghostline couldn't read this work item. Try again in a moment." };
    }
    const key = issue.key || ref;
    const labels = issue.fields?.labels || [];
    const attachments = issue.fields?.attachment || [];
    const attachmentIds = attachments.map((a) => String(a.id));
    const exemptLabels = new Set([EXEMPT_LABEL, settings?.enforcement?.exemptLabel].filter(Boolean));
    const usedExempt = labels.find((l) => exemptLabels.has(l)) ?? null;
    const plainLabels = labels.filter((l) => !exemptLabels.has(l));
    // The verdict on its own merits (no escape hatch).
    let decision = decideGate({ state, labels: plainLabels, attachmentIds, job });
    if (decision.result && GATE_ALLOWED_STATUSES.includes(state?.status)) {
      // The issue property is user-writable: only trust a passing status the app itself wrote.
      const seal = await readSealFollowingMoves(key);
      if (!sealMatches(state, seal)) decision = { result: false, errorMessage: UNSEALED_MESSAGE };
    }
    // 'When Ghostline isn't sure: allow' lets an uncertain verdict through, so that status must also be
    // one the app wrote: a hand-written 'uncertain' property gets no help from the policy.
    let policyState = state;
    if (!decision.result && state?.status === STATUS.UNCERTAIN && settings?.enforcement?.uncertainPolicy === UNCERTAIN_POLICY.ALLOW) {
      const seal = await readSealFollowingMoves(key);
      if (!sealMatches(state, seal)) policyState = null;
    }
    if (decision.result || !usedExempt) return applyGatePolicy(decision, { settings, issueKey: key, labels: plainLabels, state: policyState });
    // Escape hatch (security review): honoured only when a project admin or Jira admin added the label,
    // and never when the person whose work is being judged (the assignee, anyone assigned or
    // unassigned in the recent history, or whoever took the after photo) added it themselves. The history is always read: unassigning yourself
    // first must not skip the check.
    const afterId = String(state?.verdict?.after?.attachmentId ?? '');
    const afterPhoto = afterId ? attachments.find((a) => String(a.id) === afterId) : null;
    // A photo captured in the panel is uploaded by the app, so its author is the app: the capture
    // record names who took it (#338). Like the history, a failed read never blocks the escape hatch.
    const capturer = afterPhoto?.filename ? await capturerOf(issue.id, afterPhoto.filename).catch(() => null) : null;
    const judged = new Set([issue.fields?.assignee?.accountId, afterPhoto?.author?.accountId, capturer].filter(Boolean));
    const history = await exemptLabelHistory(key, usedExempt).catch(() => null);
    for (const id of history?.assignees ?? []) judged.add(id);
    // A label set when the work item was created is in no history entry: the creator added it. Only
    // when the whole history was read: an add in an unread part of a long history is not the creator's.
    const creator = issue.fields?.creator?.accountId ?? null;
    const addedBy = history ? (history.addedBy ?? (history.complete ? creator : null)) : null;
    const refuse = (errorMessage) => applyGatePolicy({ result: false, errorMessage }, { settings, issueKey: key, labels: plainLabels, state: policyState });
    if (addedBy && judged.has(addedBy)) return refuse(selfExemptMessage(usedExempt));
    // #490: honoured only for a project admin or Jira admin. Unknown adder or an unanswered check blocks with retry guidance; only a confirmed non-admin gets the admin message.
    if (!addedBy) return refuse(adderUnconfirmedMessage(usedExempt));
    // Added by an app account (Ghostline's own, after a reviewer's click): never ask Jira about its permissions,
    // honour it only when the app recorded the grant under its own account id. Unreadable record: unknown.
    if (history?.addedByApp) {
      // Only Ghostline's own account counts (another app's label never does), and only an add made at or after the grant.
      const grant = await readExemptGrant(issue.id).catch(() => null);
      const addedAt = Date.parse(history.addedAt ?? '');
      const granted = Boolean(grant?.appAccountId) && grant.appAccountId === addedBy && Number.isFinite(addedAt) && addedAt >= Date.parse(grant.at);
      return granted ? { result: true } : refuse(adderUnconfirmedMessage(usedExempt));
    }
    const admin = await isExemptAdmin(addedBy, issue.id);
    if (admin === 'unknown') return refuse(adderUnconfirmedMessage(usedExempt));
    if (admin !== 'admin') return refuse(notAdminMessage(usedExempt));
    return { result: true };
  } catch (e) {
    console.error(`[ghostline] done gate error for ${ref}: ${e?.message || e}`);
    return {
      result: false,
      errorMessage: clip(
        `Ghostline: Done is blocked because Ghostline couldn't check the after photo right now. Try again in a moment. In an emergency, a project admin or Jira admin can add the label "${EXEMPT_LABEL}" to skip the check.`,
      ),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Status lozenge
// ---------------------------------------------------------------------------------------------

/** Pure: lozenge label/appearance for a state. */
export function lozengeFor(state, job = null, now = Date.now()) {
  if (isStaleVerifying(state, job, now)) return { label: 'Verification stalled', type: 'moved' };
  const status = state?.status || STATUS.NONE;
  switch (status) {
    case STATUS.PASS:
      return { label: 'Verified', type: 'success' };
    case STATUS.OVERRIDDEN_PASS:
      return { label: 'Approved', type: 'success' };
    case STATUS.FAIL:
      return { label: 'Not fixed', type: 'removed' };
    case STATUS.OVERRIDDEN_FAIL:
      return { label: 'Rejected', type: 'removed' };
    case STATUS.UNCERTAIN:
      return { label: 'Needs review', type: 'moved' };
    case STATUS.VERIFYING:
      return { label: 'Verifying', type: 'inprogress' };
    case STATUS.BASELINED:
      return { label: 'Ready for after photo', type: 'new' };
    default:
      return { label: 'No before photo', type: 'default' };
  }
}

/** dynamicProperties handler for the jira:issueContext module. */
export async function statusLozenge(payload) {
  const ref = issueRefOf(payload);
  let state = null;
  let job = null;
  if (ref) {
    try {
      // The job record only refines a 'verifying' lozenge; never let it break the read.
      [state, job] = await Promise.all([getState(ref), Promise.resolve().then(() => getJob(ref)).catch(() => null)]);
    } catch (e) {
      console.warn(`[ghostline] lozenge state read failed for ${ref}: ${e?.message || e}`);
      return { status: { type: 'lozenge', value: { label: 'Unavailable', type: 'default' } } };
    }
  }
  let value = lozengeFor(state, job);
  if (ref && GATE_ALLOWED_STATUSES.includes(state?.status)) {
    // Same rule as the Done gate: a pass whose verified after photo was removed no longer shows as verified.
    try {
      const issue = await getIssue(ref, ['attachment']);
      const attachmentIds = (issue?.fields?.attachment ?? []).map((a) => String(a.id));
      if (issue && !decideGate({ state, attachmentIds, job }).result) value = { label: 'After photo removed', type: 'removed' };
    } catch {
      /* keep the status-only lozenge */
    }
  }
  return { status: { type: 'lozenge', value } };
}
