// Pure helpers for the issue-property status machine (no I/O, safe to import anywhere).
//
// `verifying` is a transient status: queueVerify sets it (remembering the status it replaced in
// `priorStatus`) and the verify job always moves it on. These helpers give every reader the same
// answer to "what was the status before this verification?" and "is this verification stuck?",
// so a killed consumer or a failed queue push never leaves a work item blocked forever.
import { STATUS, VERDICT } from '../contracts.js';

/** A queued/running job older than this is no longer considered in flight. */
export const JOB_STALE_MS = 15 * 60 * 1000;
/** A `verifying` status older than this, with no job in flight, is stuck. */
export const VERIFYING_STALE_MS = 15 * 60 * 1000;

export const OVERRIDE_STATUSES = new Set([STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);

/**
 * True when the check behind a verdict never finished: a question was left unanswered because the model
 * could not be reached (no key, outage, budget) or the visual check errored part-way. Such a verdict can
 * still carry a model name (an earlier call of the same run answered), but it is not a model's final
 * answer: it is never reused, and re-verifying the same AFTER photo is not a re-judge.
 */
export const verdictUnfinished = (v) =>
  Object.values(v?.analysis?.unanswered ?? {}).some((u) => u === 'model-unavailable' || u === 'check-failed');

/**
 * True for a Needs review verdict the AI never judged: no model answered (no key, budget paused, outage,
 * a failed check, no before photo, an unreadable photo). A reviewer's decision on it says nothing about
 * the model, so it never moves calibration.
 */
export const verdictNeverJudged = (v) =>
  v?.verdict === VERDICT.UNCERTAIN && (!v.model || v.model === 'none' || verdictUnfinished(v));

/** Status a model verdict maps to. */
export function statusOfVerdict(verdict) {
  if (verdict === VERDICT.PASS) return STATUS.PASS;
  if (verdict === VERDICT.FAIL) return STATUS.FAIL;
  return STATUS.UNCERTAIN;
}

/** Status derived from the stored evidence alone (ignores `status`). */
export function derivedStatus(state) {
  if (state?.verdict?.verdict) return statusOfVerdict(state.verdict.verdict);
  if (state?.baseline?.before?.attachmentId) return STATUS.BASELINED;
  return STATUS.NONE;
}

/**
 * The settled (non-transient) status of a work item: the current status unless it is `verifying`,
 * in which case the status queueVerify replaced (`priorStatus`), else one derived from the evidence.
 */
export function settledStatus(state) {
  const status = state?.status;
  if (status && status !== STATUS.VERIFYING) return status;
  const prior = state?.priorStatus;
  if (prior && prior !== STATUS.VERIFYING) return prior;
  return derivedStatus(state);
}

/**
 * The after photo the stored result is about, for classifyPhotos: `{ id, rejected }`, or null when there is
 * none. `rejected` when it was Not fixed or a reviewer turned it down, so a newer photo is the one to check.
 */
export function judgedAfterOf(state) {
  const id = state?.verdict?.after?.attachmentId;
  if (id == null || id === '') return null;
  return { id: String(id), rejected: [STATUS.FAIL, STATUS.OVERRIDDEN_FAIL].includes(settledStatus(state)) };
}

/** True when a KVS job record is queued/running and recent. Unparseable timestamps count as recent. */
export function jobIsInFlight(job, now = Date.now(), staleMs = JOB_STALE_MS) {
  if (!job || !['queued', 'running'].includes(job.state)) return false;
  const at = Date.parse(job.at || '');
  return !Number.isFinite(at) || now - at < staleMs;
}

/**
 * A `verifying` status that will never finish on its own: no job is in flight and either the job
 * already ended (done/error) after the status was set, or the status is older than VERIFYING_STALE_MS.
 * @param {object|null} state  issue property
 * @param {object|null} job    KVS job record ({kind, state, at, error})
 */
export function isStaleVerifying(state, job, now = Date.now()) {
  if (state?.status !== STATUS.VERIFYING) return false;
  if (jobIsInFlight(job, now)) return false;
  const updated = Date.parse(state?.updatedAt || '');
  if (job && ['done', 'error'].includes(job.state)) {
    const ended = Date.parse(job.at || '');
    // A job that ended after the status was set can no longer move it on.
    if (!Number.isFinite(updated) || !Number.isFinite(ended) || ended >= updated) return true;
  }
  return Number.isFinite(updated) && now - updated > VERIFYING_STALE_MS;
}
