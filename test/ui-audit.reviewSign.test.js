import { describe, it, expect } from 'vitest';
import { countersign, holdMs, signWhen, skipsHold, SIGN_COLLAPSE_AT_MS, SIGN_HOLD_MS, SIGN_HOLD_REDUCED_MS } from '../static/audit/src/lib/reviewSign.js';

describe('review queue countersignature (#106)', () => {
  it('signs in the panel shape: "18 Dec 14:05", local time, two-digit clock', () => {
    expect(signWhen(new Date(2026, 11, 18, 14, 5))).toBe('18 Dec 14:05');
    expect(signWhen(new Date(2026, 0, 3, 9, 7))).toBe('3 Jan 09:07');
    expect(signWhen('not a date')).toBeNull();
  });

  it('approve stamps Verified in pass ink, reject stamps Not fixed in fail ink; the row says the decision', () => {
    const at = new Date(2026, 11, 18, 14, 5);
    expect(countersign('approve', at)).toEqual({ state: 'pass', word: 'Verified', rowWord: 'Approved', sign: 'Reviewed by you, 18 Dec 14:05' });
    expect(countersign('reject', at)).toEqual({ state: 'fail', word: 'Not fixed', rowWord: 'Rejected', sign: 'Reviewed by you, 18 Dec 14:05' });
    expect(countersign('approve', new Date(NaN)).sign).toBe('Reviewed by you');
  });

  it('holds 900ms, or 400ms with reduced motion; the row folds before the hold ends', () => {
    expect(holdMs(false)).toBe(SIGN_HOLD_MS);
    expect(SIGN_HOLD_MS).toBe(900);
    expect(holdMs(true)).toBe(SIGN_HOLD_REDUCED_MS);
    expect(SIGN_HOLD_REDUCED_MS).toBe(400);
    expect(SIGN_COLLAPSE_AT_MS).toBe(700);
    expect(SIGN_COLLAPSE_AT_MS).toBeLessThan(SIGN_HOLD_MS);
  });

  it('J, K, A and R skip the hold (either case); other keys do not', () => {
    for (const k of ['j', 'K', 'a', 'R']) expect(skipsHold(k)).toBe(true);
    for (const k of ['ArrowRight', 'Enter', 'x', '', undefined]) expect(skipsHold(k)).toBe(false);
  });
});
