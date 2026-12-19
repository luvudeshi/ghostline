import { describe, it, expect } from 'vitest';
import { isStalledVerifying, VERIFYING_STALE_MS, JOB_STALE_MS } from '../static/panel/src/lib/status.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

describe('isStalledVerifying (static/panel/src/lib/status.js)', () => {
  it('is false when the status is not verifying', () => {
    expect(isStalledVerifying({ status: 'pass', updatedAt: ago(VERIFYING_STALE_MS * 4) }, null, NOW)).toBe(false);
    expect(isStalledVerifying(null, null, NOW)).toBe(false);
  });

  it('is false while a recent job is queued or running', () => {
    const state = { status: 'verifying', updatedAt: ago(VERIFYING_STALE_MS * 4) };
    expect(isStalledVerifying(state, { state: 'running', at: ago(60 * 1000) }, NOW)).toBe(false);
    expect(isStalledVerifying(state, { state: 'queued', at: ago(60 * 1000) }, NOW)).toBe(false);
  });

  it('is true when the running job itself has gone stale and the status is old', () => {
    const state = { status: 'verifying', updatedAt: ago(VERIFYING_STALE_MS + 1) };
    expect(isStalledVerifying(state, { state: 'running', at: ago(JOB_STALE_MS) }, NOW)).toBe(true);
  });

  it('is true when the job ended after the status was set', () => {
    const state = { status: 'verifying', updatedAt: ago(2 * 60 * 1000) };
    expect(isStalledVerifying(state, { state: 'done', at: ago(60 * 1000) }, NOW)).toBe(true);
    expect(isStalledVerifying(state, { state: 'error', at: ago(60 * 1000) }, NOW)).toBe(true);
  });

  it('is false when a finished job is older than a fresh status', () => {
    const state = { status: 'verifying', updatedAt: ago(60 * 1000) };
    expect(isStalledVerifying(state, { state: 'done', at: ago(5 * 60 * 1000) }, NOW)).toBe(false);
  });

  it('is true for a finished job with no usable time', () => {
    const state = { status: 'verifying', updatedAt: ago(60 * 1000) };
    expect(isStalledVerifying(state, { state: 'done' }, NOW)).toBe(true);
  });

  it('turns true only once the status is older than VERIFYING_STALE_MS', () => {
    expect(isStalledVerifying({ status: 'verifying', updatedAt: ago(VERIFYING_STALE_MS) }, null, NOW)).toBe(false);
    expect(isStalledVerifying({ status: 'verifying', updatedAt: ago(VERIFYING_STALE_MS + 1) }, null, NOW)).toBe(true);
  });

  it('is false with no job and no usable updatedAt', () => {
    expect(isStalledVerifying({ status: 'verifying' }, null, NOW)).toBe(false);
  });
});
