import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const { reviewOutcome } = await import('../src/rovo/format.js');

describe('reviewOutcome', () => {
  it('approve on an open work item allows Done', () => {
    expect(reviewOutcome('approve')).toBe('Fix approved by reviewer. Done is allowed.');
    expect(reviewOutcome('approve', false)).toBe('Fix approved by reviewer. Done is allowed.');
  });

  it('approve on a closed work item says the audit counts it as fixed', () => {
    expect(reviewOutcome('approve', true)).toBe('Fix approved by reviewer. The work item is already closed; the audit now counts it as fixed.');
  });

  it('reject on an open work item keeps Done blocked', () => {
    expect(reviewOutcome('reject')).toBe('Fix rejected by reviewer. Done stays blocked until a new after photo shows the fix.');
  });

  it('#155 reject where Jira blocks Done (or the gate is unknown) keeps the blocking claim', () => {
    const blocked = 'Fix rejected by reviewer. Done stays blocked until a new after photo shows the fix.';
    expect(reviewOutcome('reject', false, { doneBlocked: true })).toBe(blocked);
    expect(reviewOutcome('reject', false, { doneBlocked: null })).toBe(blocked);
    expect(reviewOutcome('reject', false, {})).toBe(blocked);
  });

  it('#155 reject where Jira does not block Done: no blocking claim', () => {
    const text = reviewOutcome('reject', false, { doneBlocked: false });
    expect(text).toBe('Fix rejected by reviewer. A new after photo is needed to show the fix.');
    expect(text).not.toMatch(/blocked/);
    // Approvals and closed work items do not depend on the gate.
    expect(reviewOutcome('approve', false, { doneBlocked: false })).toBe('Fix approved by reviewer. Done is allowed.');
    expect(reviewOutcome('reject', true, { doneBlocked: false })).toBe(reviewOutcome('reject', true));
  });

  it('reject on a closed work item asks to reopen it', () => {
    expect(reviewOutcome('reject', true)).toBe('Fix rejected by reviewer. The work item is already closed: reopen it so the work is redone.');
  });

  it('treats any decision other than exactly approve as a rejection', () => {
    const rejected = reviewOutcome('reject');
    expect(reviewOutcome('Approve')).toBe(rejected);
    expect(reviewOutcome(undefined)).toBe(rejected);
    expect(reviewOutcome('')).toBe(rejected);
  });
});
