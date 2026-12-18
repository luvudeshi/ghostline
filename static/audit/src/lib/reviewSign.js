/**
 * The review queue's countersignature (issue #106): after a reviewer decides, the decided work item stays on screen
 * for a moment and gets the compact review stamp, then the queue moves on. Pure helpers, so the timing and the words
 * are testable without a browser.
 */

/** How long the countersigned item holds before the next one opens. Reduced motion: no seat, a shorter hold. */
export const SIGN_HOLD_MS = 900;
export const SIGN_HOLD_REDUCED_MS = 400;
/** When the decided queue row starts to fold away (it takes --gl-dur-state, 220ms). */
export const SIGN_COLLAPSE_AT_MS = 700;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

/** "18 Dec 14:05", the same shape as the panel's countersignature. Local time. */
export function signWhen(at) {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * What the countersigned item shows for a decision. The stamp carries the verdict word (glossary: Verified /
 * Not fixed); the queue row carries the reviewer's word (Approved / Rejected).
 */
export function countersign(decision, at = new Date()) {
  const approve = decision === 'approve';
  const when = signWhen(at);
  return {
    state: approve ? 'pass' : 'fail',
    word: approve ? 'Verified' : 'Not fixed',
    rowWord: approve ? 'Approved' : 'Rejected',
    sign: when ? `Reviewed by you, ${when}` : 'Reviewed by you',
  };
}

export function holdMs(reducedMotion) {
  return reducedMotion ? SIGN_HOLD_REDUCED_MS : SIGN_HOLD_MS;
}

export function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Keys that end the hold early (J, K, A, R). They only end it: nothing acts on an item the reviewer has not seen. */
export function skipsHold(key) {
  return ['j', 'k', 'a', 'r'].includes(String(key || '').toLowerCase());
}
