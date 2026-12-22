/**
 * Pure presentation logic for the panel: which screen to show, verdict styling, friendly flag text and
 * the "is the verification I asked for finished?" test used by the poller.
 * Status/flag codes mirror src/contracts.js (the Custom UI bundle cannot import backend files).
 */

export const STATUS = {
  NONE: 'none',
  BASELINED: 'baselined',
  VERIFYING: 'verifying',
  PASS: 'pass',
  FAIL: 'fail',
  UNCERTAIN: 'uncertain',
  OVERRIDDEN_PASS: 'override_pass',
  OVERRIDDEN_FAIL: 'override_fail',
};

export const TERMINAL_STATUSES = [
  STATUS.PASS,
  STATUS.FAIL,
  STATUS.UNCERTAIN,
  STATUS.OVERRIDDEN_PASS,
  STATUS.OVERRIDDEN_FAIL,
];

export const POLL_INTERVAL_MS = 2500;
export const POLL_TIMEOUT_MS = 4 * 60 * 1000;

/** Visual tone + copy per status. `tone` maps to CSS classes (success/danger/warning/neutral/info). */
export const STATUS_META = {
  none: { tone: 'neutral', label: 'No before photo', title: 'Waiting for a before photo' },
  analysing: { tone: 'info', label: 'Reading before photo', title: 'Reading the before photo' }, // UI-only pseudo-status
  unread: { tone: 'warning', label: 'Before photo not read', title: 'The before photo was not read' }, // UI-only pseudo-status
  // The issue-context view never starts a read, so a photo nobody has read yet is not "Reading" there.
  not_read_yet: { tone: 'neutral', label: 'Before photo not read yet', title: 'The before photo is not read yet' }, // UI-only pseudo-status
  baselined: { tone: 'info', label: 'Ready for after photo', title: 'Ready for the after photo' },
  verifying: { tone: 'info', label: 'Verifying fix', title: 'Verifying fix' },
  pass: { tone: 'success', label: 'Verified', title: 'Verified' },
  fail: { tone: 'danger', label: 'Not fixed', title: 'Not fixed' },
  uncertain: { tone: 'warning', label: 'Needs review', title: 'Needs review' },
  override_pass: { tone: 'success', label: 'Approved', title: 'Fix approved' },
  override_fail: { tone: 'danger', label: 'Rejected', title: 'Fix rejected' },
  // UI-only pseudo-status: a pass whose verified after photo was removed (getState's afterMissing), so Done is blocked.
  after_removed: { tone: 'danger', label: 'After photo removed', title: 'After photo removed' },
};

export function statusMeta(status) {
  return STATUS_META[status] || STATUS_META.none;
}

/** Friendly copy for forensic flags (codes from FLAGS in src/contracts.js). */
export const FLAG_TEXT = {
  after_identical_to_before: { label: 'Same photo', help: 'The after photo is the before photo again.' },
  after_reused_from_other_issue: {
    label: 'Reused photo',
    help: 'This after photo already appears on another work item.',
  },
  after_similar_to_other_issue: {
    label: 'Similar photo',
    help: 'This after photo closely resembles a photo on another work item. A reviewer should check it is a new photo.',
  },
  after_captured_before_ticket: {
    label: 'Taken before the report',
    help: 'The camera time is earlier than when the problem was reported.',
  },
  after_captured_before_before: {
    label: 'Taken before the before photo',
    help: 'The after photo was taken before the before photo.',
  },
  gps_mismatch: { label: 'GPS far from the before photo', help: 'The two photos were taken far apart.' },
  no_exif: { label: 'No capture time', help: 'No capture time or location could be read from the photo.' },
  low_alignment: { label: 'Different angle', help: 'The after photo was not lined up with the ghost of the before photo.' },
};

export function flagText(flag) {
  const code = typeof flag === 'string' ? flag : flag?.code;
  const known = FLAG_TEXT[code];
  const detail = typeof flag === 'object' && flag?.detail ? String(flag.detail).trim() : '';
  // One sentence to show, as the server's describeFlag picks it: the backend's own detail when it is a full
  // sentence (src/pipeline/forensics.js writes those), otherwise the help text. Short fragments are not shown.
  const sentence = /[.!?]$/.test(detail) ? detail : '';
  if (known) return { ...known, detail, text: sentence || known.help, hard: Boolean(flag?.hard) };
  const label = String(code || 'Unknown check')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
  return { label, help: detail, detail, text: detail, hard: Boolean(flag?.hard) };
}

export const QUESTIONS = [
  { key: 'samePlace', label: 'Same place?', progress: 'Matching the scene to the before photo' },
  { key: 'defectResolved', label: 'Fixed?', progress: 'Comparing close-ups of the reported area' },
  { key: 'claimSupported', label: 'Matches the comment?', progress: 'Checking the photo against the resolution comment' },
];

export function answerMeta(answer) {
  if (answer === 'yes') return { tone: 'success', text: 'Yes' };
  if (answer === 'no') return { tone: 'danger', text: 'No' };
  if (answer === 'uncertain') return { tone: 'warning', text: 'Unsure' };
  return { tone: 'neutral', text: 'Not checked' };
}

/** Row text for a question the model never answered (verdict.analysis.unanswered[key]). */
export const NOT_ASKED_TEXT = {
  'photo-check-failed': 'Not needed: a photo check failed',
  'different-place': 'Not needed: a different place',
  'no-comment': 'No resolution comment to check',
  'model-unavailable': 'Not checked',
  'check-failed': 'Not checked: the check didn’t finish',
};

/** Hard forensic flags on a verdict (any one decides it before the visual check runs). */
export function hardFlagsOf(verdict) {
  return Array.isArray(verdict?.flags) ? verdict.flags.filter((f) => f?.hard) : [];
}

/**
 * Why a verdict question was never put to the model, or null when it was answered. Unanswered
 * questions hold the 'uncertain' placeholder, which must not read as the model's "Unsure".
 * Newer verdicts say so in `analysis.unanswered`; older ones are worked out from the verdict.
 */
export function notAskedReason(verdict, key) {
  if (!verdict) return null;
  const stored = verdict.analysis?.unanswered;
  if (stored && typeof stored === 'object') return stored[key] || null;
  const answer = verdict[key];
  if (answer === 'yes' || answer === 'no') return null;
  if (hardFlagsOf(verdict).length) return 'photo-check-failed';
  if (key === 'claimSupported' && !verdict.resolutionComment) return 'no-comment';
  // The job's own failure verdict (model 'none') or an unreadable photo (analysis null).
  if (verdict.model === 'none' || verdict.analysis === null) return 'check-failed';
  const a = verdict.analysis;
  if (a && typeof a === 'object') {
    if (Array.isArray(a.models) && a.models.length === 0) return 'model-unavailable';
    if (key !== 'samePlace' && verdict.samePlace === 'no' && !a.afterCropRegion) return 'different-place';
  }
  return null;
}

/** answerMeta for a stored verdict: a question that was never asked reads as not checked, not "Unsure". */
export function verdictAnswer(verdict, key) {
  const reason = notAskedReason(verdict, key);
  if (reason) return { tone: 'neutral', text: NOT_ASKED_TEXT[reason] || 'Not checked', notAsked: reason };
  return answerMeta(verdict?.[key]);
}

/** Reviewer decision that belongs to the shown status (a later verdict supersedes an old review). */
export function currentReview(state) {
  const review = state?.review || null;
  if (!review) return null;
  return state?.status === STATUS.OVERRIDDEN_PASS || state?.status === STATUS.OVERRIDDEN_FAIL ? review : null;
}

/** A queued/running job older than this is no longer in flight (mirrors src/jobs/status.js). */
export const JOB_STALE_MS = 15 * 60 * 1000;
/** A `verifying` status older than this with no job in flight is stuck (mirrors src/jobs/status.js). */
export const VERIFYING_STALE_MS = 15 * 60 * 1000;

/** Queued/running and recent. A consumer killed by the platform never moves its job record on. */
export function jobInFlight(job, now = Date.now()) {
  if (!job || (job.state !== 'queued' && job.state !== 'running')) return false;
  const at = Date.parse(job.at || '');
  return !Number.isFinite(at) || now - at < JOB_STALE_MS;
}

/**
 * The status says `verifying` but nothing will ever move it on: no job in flight and either the job
 * ended after the status was set, or the status is older than VERIFYING_STALE_MS.
 */
export function isStalledVerifying(state, job, now = Date.now()) {
  if (state?.status !== STATUS.VERIFYING) return false;
  if (jobInFlight(job, now)) return false;
  const updated = Date.parse(state?.updatedAt || '');
  if (job && (job.state === 'done' || job.state === 'error')) {
    const ended = Date.parse(job.at || '');
    if (!Number.isFinite(updated) || !Number.isFinite(ended) || ended >= updated) return true;
  }
  return Number.isFinite(updated) && now - updated > VERIFYING_STALE_MS;
}

/** A pass or an approval whose after photo is still attached, or a work item that is already Done. */
function verdictStands(data) {
  if (data?.issueStatusCategory === 'done') return true;
  const status = data?.state?.status;
  return (status === STATUS.PASS || status === STATUS.OVERRIDDEN_PASS) && !data?.afterMissing;
}

/**
 * When the running check began, for the timer and the "No result yet" timeout of a panel opened mid-check:
 * the job's own start, not the moment the panel was opened. Never in the future (a phone's clock can lag).
 */
export function checkStartedAt(job, now = Date.now()) {
  const at = Date.parse(job?.startedAt || job?.at || '');
  return Number.isFinite(at) ? Math.min(at, now) : now;
}

/**
 * Did the model really judge the photos? No API key, a used-up budget, an unreadable photo and a check that
 * died all store confidence 0, which is a placeholder and must not be shown as "Unsure, 0%".
 */
export function certaintyMeasured(verdict) {
  if (!verdict || hardFlagsOf(verdict).length) return false;
  if (!verdict.model || verdict.model === 'none' || verdict.analysis === null) return false;
  const models = verdict.analysis?.models;
  return !(Array.isArray(models) && models.length === 0);
}

/**
 * A newer after photo than the one the verdict is about, attached but not checked (its check failed to
 * start, or it was added in Jira): the verdict screen offers to verify it. Null when there is none.
 */
export function uncheckedAfter(state, photos, newestAfter) {
  const judged = state?.verdict?.after;
  if (!newestAfter || !judged?.attachmentId || String(newestAfter.id) === String(judged.attachmentId)) return null;
  const [taken, was] = [Date.parse(newestAfter.created ?? ''), Date.parse(judged.created ?? '')];
  if (Number.isFinite(taken) && Number.isFinite(was) && taken < was) return null;
  return verifiableAttachedAfter(state, { before: photos?.before, after: newestAfter });
}

/** What to do next on a settled verdict, for the sidebar summary. Null when nothing is left to do there. */
export function verdictNextStep(status, { done = false } = {}) {
  if (done) return null;
  if (status === STATUS.FAIL || status === STATUS.OVERRIDDEN_FAIL) return 'Open the Ghostline panel to capture a new after photo.';
  if (status === STATUS.UNCERTAIN) return 'Waiting for a reviewer. You can also capture a clearer after photo in the Ghostline panel.';
  return null;
}

/**
 * Decide which screen the panel should show for a getState response.
 * @param {{state?:object|null, photos?:{before?:object|null, after?:object|null}, job?:object|null}} data
 * A verify job that errored, or a `verifying` status whose job died (consumer timeout), falls back to
 * the previous screen (verdict or baselined) so the panel never spins forever; App explains it in a
 * banner and the technician can re-run or take a new photo. Stale queued/running jobs are ignored.
 * @returns {'empty'|'baselining'|'needs-baseline'|'baselined'|'verifying'|'verdict'}
 */
export function screenFor(data, now = Date.now()) {
  const state = data?.state || null;
  const status = state?.status || STATUS.NONE;
  const job = data?.job || null;
  const jobActive = jobInFlight(job, now);
  const verifyFailed = (job?.state === 'error' && job.kind === 'verify') || isStalledVerifying(state, job, now);
  if ((status === STATUS.VERIFYING && !verifyFailed) || (jobActive && job.kind === 'verify')) return 'verifying';
  // The before photo that was read is gone (getState's beforeMissing): a new after photo has nothing to be
  // lined up with, so read the replacement, or ask for one. A verified or closed item keeps its verdict.
  if (data?.beforeMissing && !verdictStands(data)) {
    if (jobActive && job.kind === 'baseline') return 'baselining';
    return data?.photos?.before ? 'needs-baseline' : 'empty';
  }
  if (TERMINAL_STATUSES.includes(status) && state?.verdict) return 'verdict';
  if (TERMINAL_STATUSES.includes(status) && state?.review) return 'verdict';
  if (verifyFailed && state?.verdict?.verdict) return 'verdict';
  if (state?.baseline) return 'baselined';
  if (jobActive && job.kind === 'baseline') return 'baselining';
  if (data?.photos?.before) return 'needs-baseline';
  return 'empty';
}

/**
 * The header's status while the before photo is not read yet ('needs-baseline' or 'baselining' screen):
 * 'analysing' only while a read is really running, 'unread' once it failed, was refused (`refused`: the
 * last request to read it threw, tracked apart from the dismissible banner) or timed out
 * (the body then offers Try again or Read before photo). The same conditions as PendingBaseline.
 */
export function baselineHeaderStatus({ screen, job, refused = false, busy = false, timedOut = false }) {
  if (busy) return 'analysing';
  const failed = job?.kind === 'baseline' && job?.state === 'error';
  if (screen === 'needs-baseline' && (failed || refused)) return 'unread';
  if (screen === 'baselining' && timedOut) return 'unread';
  return 'analysing';
}

/**
 * Has the verification we are waiting for finished?
 * @param {object} next        latest getState response
 * @param {{afterAttachmentId?:string|null, prevVerdictAt?:string|null, sawActive?:boolean}} waitFor
 * @returns {'done'|'error'|'pending'}
 */
export function verificationProgress(next, waitFor = {}) {
  const job = next?.job;
  if (job?.state === 'error' && job.kind !== 'baseline') return 'error';
  const state = next?.state;
  const status = state?.status;
  if (!TERMINAL_STATUSES.includes(status)) return 'pending';
  const verdict = state?.verdict;
  const jobActive = job && (job.state === 'queued' || job.state === 'running');
  if (jobActive) return 'pending';
  if (
    waitFor.afterAttachmentId != null &&
    verdict?.after?.attachmentId != null &&
    String(verdict.after.attachmentId) === String(waitFor.afterAttachmentId)
  ) {
    return 'done';
  }
  if (waitFor.sawActive) return 'done';
  if (verdict?.createdAt && verdict.createdAt !== waitFor.prevVerdictAt) return 'done';
  return 'pending';
}

/**
 * One poll of the verification the panel waits for. `next` is the latest getState, or null when that
 * call failed: the wait still times out then, so a panel that is offline or whose reads keep failing
 * never polls forever. A finished check wins over the timeout (a reload after "No result yet").
 * @param {object|null} next
 * @param {{since:number, afterAttachmentId?:string|null, prevVerdictAt?:string|null, sawActive?:boolean}} waitFor
 * @returns {'done'|'error'|'timeout'|'pending'}
 */
export function waitStep(next, waitFor, now = Date.now()) {
  if (next) {
    const p = verificationProgress(next, waitFor);
    if (p !== 'pending') return p;
  }
  return now - (waitFor?.since ?? now) > POLL_TIMEOUT_MS ? 'timeout' : 'pending';
}

/**
 * requestVerify answered alreadyQueued: another request holds the check of this photo. What should the
 * panel do, given the getState read right after that answer?
 *  - 'wait': a check is in flight (a queued/running job, or a verifying status that is not stalled), or
 *    the read failed: wait
 *    for it, as one the panel saw running (sawActive) for this photo (afterAttachmentId).
 *  - 'done': no check is in flight and the verdict changed since the click: it is already on screen.
 *  - 'idle': no check is in flight and the verdict is unchanged: nothing will come, so do not wait
 *    (the panel would sit on the checking screen until POLL_TIMEOUT_MS); show a short note instead.
 * @param {object|null} next   getState response read after the answer (null when that read failed)
 * @param {string|null} prevVerdictAt  verdict.createdAt when the button was pressed
 * @returns {'wait'|'done'|'idle'}
 */
export function alreadyQueuedStep(next, prevVerdictAt) {
  if (!next) return 'wait';
  if (jobInFlight(next.job) || (next.state?.status === STATUS.VERIFYING && !isStalledVerifying(next.state, next.job))) return 'wait';
  const at = next.state?.verdict?.createdAt ?? null;
  return at != null && at !== (prevVerdictAt ?? null) ? 'done' : 'idle';
}

/**
 * The attached after photo the baseline screen may offer to verify, or null. Never the before photo,
 * and never a photo taken before the work item was reopened: it can't prove the new round of work, and
 * the resolver refuses it (src/resolvers/panel.js assertMayVerify, same rule).
 */
export function verifiableAttachedAfter(state, photos) {
  const after = photos?.after;
  const beforeId = state?.baseline?.before?.attachmentId || photos?.before?.id;
  if (!after || String(after.id) === String(beforeId)) return null;
  const reopened = Date.parse(state?.reopenedAt ?? '');
  const taken = Date.parse(after.created ?? '');
  if (Number.isFinite(reopened) && (!Number.isFinite(taken) || taken < reopened)) return null;
  return after;
}

export function formatConfidence(c) {
  if (c == null || !Number.isFinite(Number(c))) return '–';
  return `${Math.round(Number(c))}%`;
}

export function timeAgo(iso, now = Date.now()) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}
