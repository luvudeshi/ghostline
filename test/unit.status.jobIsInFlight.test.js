import { describe, it, expect } from 'vitest';
import { jobIsInFlight, JOB_STALE_MS } from '../src/jobs/status.js';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

describe('jobIsInFlight', () => {
  it('is false with no job', () => {
    expect(jobIsInFlight(null, NOW)).toBe(false);
    expect(jobIsInFlight(undefined, NOW)).toBe(false);
  });
  it('is true for a recent queued or running job', () => {
    expect(jobIsInFlight({ state: 'queued', at: ago(1000) }, NOW)).toBe(true);
    expect(jobIsInFlight({ state: 'running', at: ago(60 * 1000) }, NOW)).toBe(true);
  });
  it('is false for a job that already ended', () => {
    expect(jobIsInFlight({ state: 'done', at: ago(1000) }, NOW)).toBe(false);
    expect(jobIsInFlight({ state: 'error', at: ago(1000) }, NOW)).toBe(false);
    expect(jobIsInFlight({ at: ago(1000) }, NOW)).toBe(false);
  });
  it('stops counting exactly at the stale limit', () => {
    expect(JOB_STALE_MS).toBe(15 * 60 * 1000);
    expect(jobIsInFlight({ state: 'running', at: ago(JOB_STALE_MS - 1) }, NOW)).toBe(true);
    expect(jobIsInFlight({ state: 'running', at: ago(JOB_STALE_MS) }, NOW)).toBe(false);
  });
  it('honours a custom stale limit', () => {
    expect(jobIsInFlight({ state: 'queued', at: ago(5000) }, NOW, 10000)).toBe(true);
    expect(jobIsInFlight({ state: 'queued', at: ago(10000) }, NOW, 10000)).toBe(false);
  });
  it('counts a missing or unparseable timestamp as recent', () => {
    expect(jobIsInFlight({ state: 'queued' }, NOW)).toBe(true);
    expect(jobIsInFlight({ state: 'running', at: 'not a date' }, NOW)).toBe(true);
  });
});
