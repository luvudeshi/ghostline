import { describe, it, expect } from 'vitest';
import { derivedStatus } from '../src/jobs/status.js';
import { STATUS } from '../src/contracts.js';

describe('derivedStatus', () => {
  it('is none for a missing or empty state', () => {
    expect(derivedStatus(null)).toBe(STATUS.NONE);
    expect(derivedStatus(undefined)).toBe(STATUS.NONE);
    expect(derivedStatus({})).toBe(STATUS.NONE);
  });
  it('is baselined when only a before photo is stored', () => {
    expect(derivedStatus({ baseline: { before: { attachmentId: '10001' } } })).toBe(STATUS.BASELINED);
  });
  it('is none when the baseline has no before attachment id', () => {
    expect(derivedStatus({ baseline: { before: {} } })).toBe(STATUS.NONE);
    expect(derivedStatus({ baseline: {} })).toBe(STATUS.NONE);
  });
  it('uses the stored verdict over the baseline', () => {
    const baseline = { before: { attachmentId: '10001' } };
    expect(derivedStatus({ baseline, verdict: { verdict: 'pass' } })).toBe(STATUS.PASS);
    expect(derivedStatus({ baseline, verdict: { verdict: 'fail' } })).toBe(STATUS.FAIL);
    expect(derivedStatus({ baseline, verdict: { verdict: 'uncertain' } })).toBe(STATUS.UNCERTAIN);
  });
  it('ignores the stored status field', () => {
    expect(derivedStatus({ status: STATUS.PASS })).toBe(STATUS.NONE);
    expect(derivedStatus({ status: STATUS.VERIFYING, baseline: { before: { attachmentId: '1' } } })).toBe(STATUS.BASELINED);
  });
  it('falls back to the baseline when the verdict object has no verdict', () => {
    expect(derivedStatus({ verdict: {}, baseline: { before: { attachmentId: '1' } } })).toBe(STATUS.BASELINED);
  });
});
