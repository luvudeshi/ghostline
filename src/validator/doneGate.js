// Ghostline proof-of-fix workflow validator (jira:workflowValidator) and status lozenge
// (jira:issueContext dynamicProperties).
//
// The gate lets a transition through when:
//   1. Ghostline's verdict for the work item is PASS or a reviewer override PASS
//      (GATE_ALLOWED_STATUSES), and the verified AFTER photo is still attached
//      (a reviewer override is accepted on its own); or
//   2. the work item carries the label `ghostline-exempt` — an explicit, auditable escape hatch
//      for emergencies or work that cannot be photographed (visible on the issue and in JQL:
//      `labels = ghostline-exempt`).
// Anything else is blocked with a message that tells the technician what to do next.
// The gate is read-only and fast: one issue fetch, one property read and one KVS read, in parallel.
// On any internal error it fails CLOSED with a clear message.
import { STATUS, GATE_ALLOWED_STATUSES } from '../contracts.js';
import { getIssue, getState } from '../pipeline/jira.js';
import { getJob } from '../store/kvs.js';
import { isStaleVerifying, jobIsInFlight, JOB_STALE_MS } from '../jobs/status.js';
import { getSettings, applyGatePolicy } from '../settings.js';

export const EXEMPT_LABEL = 'ghostline-exempt';
const GATE_FIELDS = ['labels', 'attachment'];
const MAX_MESSAGE = 300;
const STALE_VERIFY_MESSAGE =
  'Ghostline: the last verification did not finish. Open the Ghostline panel on this work item and run the verification again.';

/** Job freshness and stuck-'verifying' detection are shared with the panel and the review queue. */
const jobInFlight = (job, now) => jobIsInFlight(job, now, JOB_STALE_MS);

const clip = (s) => (s.length > MAX_MESSAGE ? `${s.slice(0, MAX_MESSAGE - 1)}…` : s);
const pct = (n) => (Number.isFinite(Number(n)) ? `${Math.round(Number(n))}%` : null);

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
    if (status === STATUS.OVERRIDDEN_PASS) return { result: true };
    const afterId = verdict?.after?.attachmentId;
    if (afterId && ids.has(String(afterId))) return { result: true };
    return {
      result: false,
      errorMessage: clip(
        'Ghostline: the verified AFTER photo has been removed from this work item. Capture a new AFTER photo in the Ghostline panel to re-verify the fix.',
      ),
    };
  }

  if (isStaleVerifying(state, job, now)) {
    return { result: false, errorMessage: STALE_VERIFY_MESSAGE };
  }

  if (status === STATUS.VERIFYING || jobInFlight(job, now)) {
    return {
      result: false,
      errorMessage: 'Ghostline is still verifying the AFTER photo (usually under a minute). Try the transition again shortly.',
    };
  }

  switch (status) {
    case STATUS.FAIL: {
      const reason = verdict?.reasons?.find(Boolean);
      const conf = pct(verdict?.confidence ?? state?.confidence);
      return {
        result: false,
        errorMessage: clip(
          `Ghostline could not verify the fix${conf ? ` (${conf} confidence)` : ''}: ${reason || 'the AFTER photo does not show the defect resolved'}. Finish the repair and capture a new AFTER photo in the Ghostline panel.`,
        ),
      };
    }
    case STATUS.UNCERTAIN: {
      const conf = pct(verdict?.confidence ?? state?.confidence);
      return {
        result: false,
        errorMessage: clip(
          `Ghostline verification is awaiting human review${conf ? ` (model confidence ${conf})` : ''}. A reviewer must approve it in Ghostline Audit → Review queue before this work item can be closed.`,
        ),
      };
    }
    case STATUS.OVERRIDDEN_FAIL: {
      const note = state?.review?.note ? `: "${state.review.note}"` : '';
      return {
        result: false,
        errorMessage: clip(`A reviewer rejected the proof-of-fix evidence${note}. Capture a new AFTER photo in the Ghostline panel once the repair is complete.`),
      };
    }
    case STATUS.BASELINED:
      return {
        result: false,
        errorMessage:
          'Ghostline: no AFTER photo has been verified yet. Open the Ghostline panel on this work item and capture a photo of the repair (match the ghost overlay).',
      };
    default:
      return {
        result: false,
        errorMessage:
          'Ghostline: no proof-of-fix photo yet. Attach a BEFORE photo of the problem and capture an AFTER photo of the repair in the Ghostline panel.',
      };
  }
}

/** Issue key/id from a validator or issueContext payload (shapes differ slightly by module). */
export function issueRefOf(payload) {
  const p = payload || {};
  const issue = p.issue || p.extension?.issue || p.context?.extension?.issue || p.context?.issue || {};
  return issue.key || (issue.id != null ? String(issue.id) : null);
}

/** Workflow validator handler. Returns {result, errorMessage}. Fails closed. */
export async function doneGate(payload) {
  const ref = issueRefOf(payload);
  if (!ref) {
    return { result: false, errorMessage: 'Ghostline could not identify the work item for proof-of-fix validation.' };
  }
  try {
    const [issue, state, job, settings] = await Promise.all([
      getIssue(ref, GATE_FIELDS),
      getState(ref),
      getJob(ref).catch(() => null), // job status only refines the message
      getSettings().catch(() => null), // admin settings (src/settings.js); null keeps default behaviour
    ]);
    if (!issue) {
      return { result: false, errorMessage: 'Ghostline could not read this work item to check its proof-of-fix photo.' };
    }
    const labels = issue.fields?.labels || [];
    const attachmentIds = (issue.fields?.attachment || []).map((a) => String(a.id));
    const decision = decideGate({ state, labels, attachmentIds, job });
    return applyGatePolicy(decision, { settings, issueKey: issue.key || ref, labels, state });
  } catch (e) {
    console.error(`[ghostline] done gate error for ${ref}: ${e?.message || e}`);
    return {
      result: false,
      errorMessage: clip(
        `Ghostline could not check proof-of-fix right now (${e?.message || 'internal error'}). Try again in a moment; in an emergency an admin can add the label "${EXEMPT_LABEL}" to bypass the check.`,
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
  const conf = pct(state?.confidence ?? state?.verdict?.confidence);
  switch (status) {
    case STATUS.PASS:
      return { label: conf ? `Verified ${conf}` : 'Verified', type: 'success' };
    case STATUS.OVERRIDDEN_PASS:
      return { label: 'Verified (reviewer)', type: 'success' };
    case STATUS.FAIL:
      return { label: 'Not fixed', type: 'removed' };
    case STATUS.OVERRIDDEN_FAIL:
      return { label: 'Rejected (reviewer)', type: 'removed' };
    case STATUS.UNCERTAIN:
      return { label: 'Needs review', type: 'moved' };
    case STATUS.VERIFYING:
      return { label: 'Verifying…', type: 'inprogress' };
    case STATUS.BASELINED:
      return { label: 'Awaiting after photo', type: 'default' };
    default:
      return { label: 'No proof yet', type: 'default' };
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
  return { status: { type: 'lozenge', value: lozengeFor(state, job) } };
}
