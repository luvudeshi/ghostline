import { describe, it, expect } from 'vitest';
import { isStaleVerifying, VERIFYING_STALE_MS } from '../src/jobs/status.js';
import { STATUS } from '../src/contracts.js';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const verifying = (updatedMsAgo) => ({ status: STATUS.VERIFYING, updatedAt: ago(updatedMsAgo) });

describe('isStaleVerifying', () => {
  it('is false when the status is not verifying', () => {
    expect(isStaleVerifying({ status: STATUS.PASS, updatedAt: ago(VERIFYING_STALE_MS * 10) }, null, NOW)).toBe(false);
    expect(isStaleVerifying(null, null, NOW)).toBe(false);
  });
  it('is false while a recent job is still in flight, however old the status', () => {
    const job = { state: 'running', at: ago(1000) };
    expect(isStaleVerifying(verifying(VERIFYING_STALE_MS * 10), job, NOW)).toBe(false);
  });
  it('is true when the job ended after the status was set', () => {
    expect(isStaleVerifying(verifying(5000), { state: 'done', at: ago(1000) }, NOW)).toBe(true);
    expect(isStaleVerifying(verifying(5000), { state: 'error', at: ago(5000) }, NOW)).toBe(true);
  });
  it('is false for a fresh status when the job ended before it was set', () => {
    expect(isStaleVerifying(verifying(5000), { state: 'done', at: ago(9000) }, NOW)).toBe(false);
  });
  it('is true for an ended job when either timestamp is unreadable', () => {
    expect(isStaleVerifying({ status: STATUS.VERIFYING }, { state: 'done', at: ago(1000) }, NOW)).toBe(true);
    expect(isStaleVerifying(verifying(5000), { state: 'error', at: 'bad' }, NOW)).toBe(true);
  });
  it('with no job, turns stale only after the stale limit', () => {
    expect(VERIFYING_STALE_MS).toBe(15 * 60 * 1000);
    expect(isStaleVerifying(verifying(VERIFYING_STALE_MS), null, NOW)).toBe(false);
    expect(isStaleVerifying(verifying(VERIFYING_STALE_MS + 1), null, NOW)).toBe(true);
  });
  it('with no job and no readable updatedAt, is not stale', () => {
    expect(isStaleVerifying({ status: STATUS.VERIFYING }, null, NOW)).toBe(false);
  });
  it('treats a stale queued job as not in flight', () => {
    const job = { state: 'queued', at: ago(VERIFYING_STALE_MS + 1000) };
    expect(isStaleVerifying(verifying(VERIFYING_STALE_MS + 2000), job, NOW)).toBe(true);
  });
});
