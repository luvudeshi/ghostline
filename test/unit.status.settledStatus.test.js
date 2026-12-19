import { describe, it, expect } from 'vitest';
import { settledStatus } from '../src/jobs/status.js';
import { STATUS } from '../src/contracts.js';

describe('settledStatus', () => {
  it('returns the current status when it is not verifying', () => {
    expect(settledStatus({ status: STATUS.PASS })).toBe(STATUS.PASS);
    expect(settledStatus({ status: STATUS.OVERRIDDEN_FAIL, priorStatus: STATUS.PASS })).toBe(STATUS.OVERRIDDEN_FAIL);
  });
  it('returns the prior status while verifying', () => {
    expect(settledStatus({ status: STATUS.VERIFYING, priorStatus: STATUS.BASELINED })).toBe(STATUS.BASELINED);
    expect(settledStatus({ status: STATUS.VERIFYING, priorStatus: STATUS.FAIL })).toBe(STATUS.FAIL);
  });
  it('never returns verifying, even when the prior status is verifying too', () => {
    const state = { status: STATUS.VERIFYING, priorStatus: STATUS.VERIFYING, baseline: { before: { attachmentId: '1' } } };
    expect(settledStatus(state)).toBe(STATUS.BASELINED);
  });
  it('derives from the evidence when verifying with no prior status', () => {
    expect(settledStatus({ status: STATUS.VERIFYING, verdict: { verdict: 'fail' } })).toBe(STATUS.FAIL);
    expect(settledStatus({ status: STATUS.VERIFYING })).toBe(STATUS.NONE);
  });
  it('derives from the evidence when there is no status at all', () => {
    expect(settledStatus({ baseline: { before: { attachmentId: '1' } } })).toBe(STATUS.BASELINED);
    expect(settledStatus({ status: '', verdict: { verdict: 'pass' } })).toBe(STATUS.PASS);
  });
  it('is none for a missing state', () => {
    expect(settledStatus(null)).toBe(STATUS.NONE);
    expect(settledStatus(undefined)).toBe(STATUS.NONE);
  });
});
