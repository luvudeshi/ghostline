// Panel header while the before photo is not read: it says "Reading before photo" only while a read is
// really running. Once the read failed, was refused or timed out, the body offers Try again or Read before
// photo, and the header says the before photo was not read instead of showing a running check.
import { describe, it, expect } from 'vitest';
import { baselineHeaderStatus, statusMeta } from '../static/panel/src/lib/status.js';

const failedJob = { kind: 'baseline', state: 'error', error: 'The before photo could not be decoded.', at: '2026-12-20T09:00:00.000Z' };
const runningJob = { kind: 'baseline', state: 'running', at: '2026-12-20T09:00:00.000Z' };

describe('header status before the before photo is read', () => {
  it('says reading while a read is running', () => {
    expect(baselineHeaderStatus({ screen: 'baselining', job: runningJob })).toBe('analysing');
    expect(baselineHeaderStatus({ screen: 'needs-baseline', job: null })).toBe('analysing');
    // Try again pressed: the request is in flight, so the read is running again.
    expect(baselineHeaderStatus({ screen: 'needs-baseline', job: failedJob, busy: true })).toBe('analysing');
  });

  it('says not read once the read failed', () => {
    expect(baselineHeaderStatus({ screen: 'needs-baseline', job: failedJob })).toBe('unread');
  });

  it('says not read when the read could not start', () => {
    const banner = { tone: 'danger', title: 'Ghostline couldn’t read the before photo', text: 'You need Edit permission.' };
    expect(baselineHeaderStatus({ screen: 'needs-baseline', job: null, banner })).toBe('unread');
  });

  it('says not read after the wait timed out', () => {
    expect(baselineHeaderStatus({ screen: 'baselining', job: runningJob, timedOut: true })).toBe('unread');
  });

  it('a failed verify job does not count as a failed read', () => {
    expect(baselineHeaderStatus({ screen: 'needs-baseline', job: { kind: 'verify', state: 'error' } })).toBe('analysing');
  });

  it('has its own words, not the running or the no photo ones', () => {
    const meta = statusMeta('unread');
    expect(meta.label).toBe('Before photo not read');
    expect(meta.tone).toBe('warning');
    expect(meta).not.toBe(statusMeta('none'));
    expect(statusMeta('analysing').label).toBe('Reading before photo');
  });
});
