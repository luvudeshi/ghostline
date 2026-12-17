/**
 * Live verification progress: turns the verify job record ({ stage, partial } written by the backend
 * as each step finishes, see docs/INTERNAL_API.md) into the rows of the verifying screen.
 * Pure, so the root vitest suite can test it.
 */

/** Order of the stages the backend reports. 'claim' = the comparison finished, the claim check runs on. */
export const STAGE_ORDER = ['baseline', 'forensics', 'same-place', 'fixed', 'claim', 'deciding'];

const ANSWER_STATE = { yes: 'pass', no: 'fail', uncertain: 'uncertain' };
const ANSWER_WORD = { yes: 'Yes', no: 'No', uncertain: 'Unsure' };

/** True when the job record carries live stage information for a verification. */
export function hasLiveProgress(job) {
  return Boolean(job && job.kind === 'verify' && job.state === 'running' && typeof job.stage === 'string' && STAGE_ORDER.includes(job.stage));
}

function answered(answer, reason) {
  const word = ANSWER_WORD[answer];
  if (!word) return null;
  return { state: ANSWER_STATE[answer], text: reason ? `${word}. ${reason}` : word };
}

/**
 * Rows for the verifying screen: [{ key, state: 'pending'|'idle'|'pass'|'fail'|'uncertain', text, done }].
 * `rows` gives each row's label and in-progress detail ({ key, label, detail }); returns null when the
 * job has no live stage (older backend, still queued), so the caller keeps its generic pending rows.
 */
export function progressRows(job, rows) {
  if (!hasLiveProgress(job)) return null;
  const stage = job.stage;
  const p = job.partial && typeof job.partial === 'object' ? job.partial : {};
  const at = STAGE_ORDER.indexOf(stage);
  const reached = (s) => at >= STAGE_ORDER.indexOf(s);
  const hard = Boolean(p.forensics?.hard);

  return rows.map((r) => {
    if (r.key === 'forensics') {
      if (p.forensics) {
        const n = Number(p.forensics.flags) || 0;
        if (hard) return { key: r.key, state: 'fail', text: 'A photo check failed', done: true };
        return n
          ? { key: r.key, state: 'uncertain', text: `${n} ${n === 1 ? 'thing' : 'things'} for a reviewer to look at`, done: true }
          : { key: r.key, state: 'pass', text: 'Passed', done: true };
      }
      if (stage === 'baseline') return { key: r.key, state: 'pending', text: 'Reading the before photo first', done: false };
      return { key: r.key, state: 'pending', text: r.detail, done: false };
    }

    const answer = p[r.key];
    if (r.key === 'claimSupported' && answer === 'skipped') {
      return { key: r.key, state: 'idle', text: 'No resolution comment to check', done: true };
    }
    const a = answered(answer, r.key === 'samePlace' ? p.samePlaceReason : r.key === 'defectResolved' ? p.observation : p.claimReason);
    if (a) return { key: r.key, ...a, done: true };
    if (hard) return { key: r.key, state: 'idle', text: 'Not needed: a photo check failed', done: true };
    if (p.samePlace === 'no' && stage === 'deciding') return { key: r.key, state: 'idle', text: 'Not needed: a different place', done: true };
    // 'deciding' is only reported once every question that runs has its answer: one still missing
    // was never asked (no API key on the site), so it must not spin while the verdict is stored.
    if (stage === 'deciding') return { key: r.key, state: 'idle', text: 'Not checked', done: true };

    // Running now? same-place first; then the close-up comparison and the claim check run together.
    const running = r.key === 'samePlace' ? reached('same-place') : reached('fixed');
    return running ? { key: r.key, state: 'pending', text: r.detail, done: false } : { key: r.key, state: 'idle', text: 'Waiting', done: false };
  });
}
