/**
 * Words the audit page shows, per the glossary in docs/design/DESIGN_SYSTEM.md section 11.
 * Presentation only: logic and resolver payloads stay in src/lib/.
 */
import { THRESHOLDS } from '../../../../src/contracts.js';

/** Verdict words, the same in every Ghostline app: a Done work item that still shows the problem is "Not fixed". */
export const VERDICT_WORD = {
  pass: 'Verified',
  fail: 'Not fixed',
  uncertain: 'Needs review',
  skipped: 'Not checked',
};

/** The line above the review queue. `more`: the queue was cut, so older work items wait too. */
export function queueWords(count, more = false) {
  if (more) return `Showing the ${count} most recently updated, least certain first. Older ones appear as you decide on these.`;
  return count === 1 ? '1 work item is waiting.' : `${count} work items are waiting, least certain first.`;
}

/** A reviewer's override replaces the model's word. */
export const OVERRIDE_WORD = { pass: 'Approved', fail: 'Rejected' };

export function verdictWord(verdict, override = false) {
  if (override && OVERRIDE_WORD[verdict]) return OVERRIDE_WORD[verdict];
  return VERDICT_WORD[verdict] || VERDICT_WORD.skipped;
}

/** Certainty in words first (rule 5): 0.85+ Sure, 0.6 to 0.85 Fairly sure, below 0.6 Unsure. Input is 0-100. */
export function certaintyWord(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return null;
  const p = Number(pct);
  if (p >= 85) return 'Sure';
  if (p >= 60) return 'Fairly sure';
  return 'Unsure';
}

/** Photo checks in plain words. `label` is 1 to 4 words for a tag, `sentence` is the explanation. */
const FLAG_WORDS = {
  after_identical_to_before: {
    label: 'Same photo',
    sentence: 'The after photo is the same picture as the before photo.',
  },
  after_reused_from_other_issue: {
    label: 'Reused photo',
    sentence: 'The after photo is already attached to another work item.',
  },
  after_similar_to_other_issue: {
    label: 'Similar photo',
    sentence: 'The after photo closely resembles a photo on another work item. It may be the same thing photographed again, or a recycled photo.',
  },
  after_captured_before_ticket: {
    label: 'Taken before the report',
    sentence: 'The after photo was taken before this work item was reported.',
  },
  after_captured_before_before: {
    label: 'Taken before the before photo',
    sentence: 'The after photo was taken earlier than the before photo.',
  },
  gps_mismatch: {
    label: 'GPS far from the before photo',
    sentence: `The two photos were taken more than ${THRESHOLDS.GPS_MAX_METERS} m apart.`,
  },
  no_exif: {
    label: 'No capture time',
    sentence: "The after photo has no capture time or location, so Ghostline can't date it.",
  },
  low_alignment: {
    label: 'Different angle',
    sentence: 'The after photo is framed very differently from the before photo.',
  },
};

export function flagWords(flag) {
  const w = FLAG_WORDS[flag?.code];
  if (w) return w;
  const label = String(flag?.code || 'Photo check').replace(/_/g, ' ');
  return { label: label.charAt(0).toUpperCase() + label.slice(1), sentence: '' };
}

/**
 * The one sentence a photo check shows: the server's detail when it has one (it names the other work item, the
 * distance or the time, and already says what the generic sentence says), otherwise the generic sentence.
 */
export function flagSentence(flag) {
  const d = cleanDetail(flag?.detail);
  return d || flagWords(flag).sentence;
}

/** Detail strings from the server can carry hashes ("hash distance 2"); keep only the human part. */
export function cleanDetail(detail) {
  if (!detail) return '';
  return String(detail)
    .replace(/\s*\((?:perceptual )?hash distance[^)]*\)/gi, '')
    .replace(/perceptual hash distance \d+\s*/gi, '')
    .replace(/\s*\(byte-identical image\)/gi, '')
    .trim()
    // What is left after stripping the internals can be a lone full stop: show nothing rather than ". ."
    .replace(/^[\s.,;:]+$/, '');
}

/**
 * Why "Matches the comment?" was never put to the model, or null when it was asked. The unasked question keeps an
 * 'uncertain' placeholder that must not read as the model's "Unsure" (the panel's notAskedReason). Rows written
 * before the reason was stored fall back to the hard flags: one of them always stops the check first.
 */
export function claimNotAskedReason(item) {
  const stored = item?.evidence?.unanswered;
  if (stored && typeof stored === 'object') return stored.claimSupported || null;
  const answer = item?.evidence?.answers?.claimSupported;
  if (answer === 'yes' || answer === 'no') return null;
  return (item?.flags || []).some((f) => f?.hard) ? 'photo-check-failed' : null;
}

/** One short tag (1 to 4 words) for a still-broken tile on the wall. */
export function findingTag(item) {
  const hard = item.flags.find((f) => f.hard);
  if (hard) return flagWords(hard).label;
  // A different-place fail (a confident "no" to Same place?) has no hard flag and no after box: the problem was not
  // seen in the after photo, so "Still visible" would contradict the evidence. A confident "not fixed" still is.
  const ans = item.evidence?.answers;
  if (ans?.samePlace === 'no' && ans.defectResolved !== 'no') return 'Different place';
  if (item.recurrenceOf?.length) return 'Came back';
  return 'Still visible';
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "FAC-1", "FAC-1 and FAC-2", "FAC-1, FAC-2 and FAC-3". */
export function joinWords(list) {
  const xs = list.filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** Relative age in words ("41 days ago"), the audit's convention for dates. */
export function agoWords(iso, now = Date.now()) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${plural(m, 'minute')} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${plural(h, 'hour')} ago`;
  const d = Math.round(h / 24);
  return `${plural(d, 'day')} ago`;
}

/** Period label for a window in days. */
export function periodWords(days) {
  const d = Number(days);
  if (d === 365) return 'the last year';
  return `the last ${d} days`;
}

export function periodButton(days) {
  return Number(days) === 365 ? '1 year' : `${days} days`;
}

/** Percent, no decimals. */
export function pct(n, d) {
  if (!d) return '0%';
  return `${Math.round((n / d) * 100)}%`;
}

/** Counts beat percentages when n is small: "3 of 11" under 20, else "27%". */
export function share(n, d) {
  return d < 20 ? `${n} of ${d}` : pct(n, d);
}
