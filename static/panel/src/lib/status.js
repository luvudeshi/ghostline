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
  baselined: { tone: 'info', label: 'Ready for after photo', title: 'Ready for the after photo' },
  verifying: { tone: 'info', label: 'Verifying fix', title: 'Verifying fix' },
  pass: { tone: 'success', label: 'Verified', title: 'Verified' },
  fail: { tone: 'danger', label: 'Not fixed', title: 'Not fixed' },
  uncertain: { tone: 'warning', label: 'Needs review', title: 'Needs review' },
  override_pass: { tone: 'success', label: 'Approved', title: 'Fix approved' },
  override_fail: { tone: 'danger', label: 'Rejected', title: 'Fix rejected' },
};

export function statusMeta(status) {
  return STATUS_META[status] || STATUS_META.none;
}

/** Friendly copy for forensic flags (codes from FLAGS in src/contracts.js). */
export const FLAG_TEXT = {
  after_identical_to_before: { label: 'Same photo as before', help: 'The after photo is the before photo again.' },
  after_reused_from_other_issue: {
    label: 'Photo reused',
    help: 'This after photo already appears on another work item.',
  },
  after_similar_to_other_issue: {
    label: 'Looks like another ticket’s photo',
    help: 'This after photo closely resembles a photo on another work item. A reviewer should check it is a new photo.',
  },
  after_captured_before_ticket: {
    label: 'Taken before the report',
    help: 'The camera time is earlier than when the problem was reported.',
  },
  after_captured_before_before: {
    label: 'Older than the before photo',
    help: 'The after photo was taken before the before photo.',
  },
  gps_mismatch: { label: 'Different location', help: 'The two photos were taken far apart.' },
  no_exif: { label: 'No camera metadata', help: 'No capture time or location could be read from the photo.' },
  low_alignment: { label: 'Angle differs', help: 'The after photo was not lined up with the ghost of the before photo.' },
};

export function flagText(flag) {
  const code = typeof flag === 'string' ? flag : flag?.code;
  const known = FLAG_TEXT[code];
  const detail = typeof flag === 'object' && flag?.detail ? String(flag.detail) : '';
  if (known) return { ...known, detail, hard: Boolean(flag?.hard) };
  const label = String(code || 'Unknown check')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
  return { label, help: detail, detail, hard: Boolean(flag?.hard) };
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
  if (TERMINAL_STATUSES.includes(status) && state?.verdict) return 'verdict';
  if (TERMINAL_STATUSES.includes(status) && state?.review) return 'verdict';
  if (verifyFailed && state?.verdict?.verdict) return 'verdict';
  if (state?.baseline) return 'baselined';
  if (jobActive && job.kind === 'baseline') return 'baselining';
  if (data?.photos?.before) return 'needs-baseline';
  return 'empty';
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
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} d ago`;
}
