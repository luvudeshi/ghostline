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

import { dateTimeWords } from './dates.js';

/** "Dec 18, 2:05 PM" (en-US), the same shape as the panel's countersignature. Local time, the user's locale. */
export function signWhen(at) {
  return dateTimeWords(at);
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

/**
 * The toast after a saved decision. Only an open work item is gated; one already closed as Done (an audit item)
 * just gets its verdict settled. A rejection says "stays blocked" only where Jira blocks Done: the resolver's
 * `doneBlocked` (src/resolvers/audit.js applyReview); a missing answer keeps the usual wording.
 * @param {{issueKey:string, open?:boolean}} item
 * @param {'approve'|'reject'} decision
 * @param {{doneBlocked?:boolean}|null} [res] submitReview's answer
 */
export function decisionToast(item, decision, res = null) {
  const approved = decision === 'approve';
  const key = item?.issueKey ?? '';
  let then;
  if (item?.open === false) then = `${key} now counts as ${approved ? 'verified' : 'not fixed'}.`;
  else if (approved) then = `${key} can now move to Done.`;
  else if (res?.doneBlocked === false) then = `${key} needs a new after photo to show the fix.`;
  else then = `${key} stays blocked.`;
  return `${approved ? 'Fix approved.' : 'Fix rejected.'} ${then}`;
}
