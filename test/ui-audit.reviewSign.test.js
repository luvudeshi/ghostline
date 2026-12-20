import { describe, it, expect } from 'vitest';
import { countersign, decisionToast, holdMs, signWhen, skipsHold, SIGN_COLLAPSE_AT_MS, SIGN_HOLD_MS, SIGN_HOLD_REDUCED_MS } from '../static/audit/src/lib/reviewSign.js';

describe('review queue countersignature (#106)', () => {
  it('signs in the shared locale shape (short month, day, hour, minute), local time', () => {
    const fmt = (d) => d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    expect(signWhen(new Date(2026, 11, 18, 14, 5))).toBe(fmt(new Date(2026, 11, 18, 14, 5)));
    expect(signWhen(new Date(2026, 0, 3, 9, 7))).toBe(fmt(new Date(2026, 0, 3, 9, 7)));
    expect(signWhen(new Date(2026, 0, 3, 9, 7))).toMatch(/Jan/);
    expect(signWhen('not a date')).toBeNull();
  });

  it('approve stamps Verified in pass ink, reject stamps Not fixed in fail ink; the row says the decision', () => {
    const at = new Date(2026, 11, 18, 14, 5);
    const when = signWhen(at);
    expect(countersign('approve', at)).toEqual({ state: 'pass', word: 'Verified', rowWord: 'Approved', sign: `Reviewed by you, ${when}` });
    expect(countersign('reject', at)).toEqual({ state: 'fail', word: 'Not fixed', rowWord: 'Rejected', sign: `Reviewed by you, ${when}` });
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

  it('#155 the decision toast says "stays blocked" only where Jira blocks Done', () => {
    const open = { issueKey: 'FAC-4', open: true };
    expect(decisionToast(open, 'approve', { ok: true })).toBe('Fix approved. FAC-4 can now move to Done.');
    expect(decisionToast(open, 'reject', { ok: true, doneBlocked: true })).toBe('Fix rejected. FAC-4 stays blocked.');
    // An older resolver (no doneBlocked) keeps the usual wording.
    expect(decisionToast(open, 'reject', { ok: true })).toBe('Fix rejected. FAC-4 stays blocked.');
    expect(decisionToast(open, 'reject', null)).toBe('Fix rejected. FAC-4 stays blocked.');
    const off = decisionToast(open, 'reject', { ok: true, doneBlocked: false });
    expect(off).toBe('Fix rejected. FAC-4 needs a new after photo to show the fix.');
    expect(off).not.toMatch(/blocked/);
    // A work item already closed as Done just gets its verdict settled.
    const closed = { issueKey: 'FAC-7', open: false };
    expect(decisionToast(closed, 'approve', { ok: true })).toBe('Fix approved. FAC-7 now counts as verified.');
    expect(decisionToast(closed, 'reject', { ok: true, doneBlocked: false })).toBe('Fix rejected. FAC-7 now counts as not fixed.');
  });
});
