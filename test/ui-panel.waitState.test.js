// Panel verify state machine: one poll of the check the panel waits for (static/panel/src/App.jsx), and
// whether an after photo already on a reopened work item may still be offered for "Verify attached photo".
import { describe, it, expect } from 'vitest';
import { POLL_TIMEOUT_MS, alreadyQueuedStep, waitStep, verifiableAttachedAfter } from '../static/panel/src/lib/status.js';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const settled = (afterId, createdAt, status = 'pass') => ({
  state: { status, verdict: { verdict: status, createdAt, after: { attachmentId: afterId } } },
  job: { kind: 'verify', state: 'done' },
});

describe('ui-panel waitStep', () => {
  const wait = { since: T0, sawActive: true, prevVerdictAt: 't1', afterAttachmentId: null };

  it('is pending while the check runs, done once a verdict lands, error when the job failed', () => {
    expect(waitStep({ state: { status: 'verifying' }, job: { kind: 'verify', state: 'running' } }, wait, T0 + 5000)).toBe('pending');
    expect(waitStep(settled('2', 't2'), wait, T0 + 60000)).toBe('done');
    expect(waitStep({ state: { status: 'verifying' }, job: { kind: 'verify', state: 'error' } }, wait, T0 + 5000)).toBe('error');
  });

  it('times out on a slow check', () => {
    const running = { state: { status: 'verifying' }, job: { kind: 'verify', state: 'running' } };
    expect(waitStep(running, wait, T0 + POLL_TIMEOUT_MS - 1)).toBe('pending');
    expect(waitStep(running, wait, T0 + POLL_TIMEOUT_MS + 1)).toBe('timeout');
  });

  it('still times out when every poll fails (offline, resolver errors): polling never runs forever', () => {
    expect(waitStep(null, wait, T0 + 1000)).toBe('pending');
    expect(waitStep(null, wait, T0 + POLL_TIMEOUT_MS + 1)).toBe('timeout');
  });

  it('a verdict that is already there wins over the timeout (a reload after "No result yet" ends the wait)', () => {
    expect(waitStep(settled('2', 't2'), wait, T0 + POLL_TIMEOUT_MS + 60000)).toBe('done');
  });
});

describe('ui-panel alreadyQueuedStep ("Verify fix again" answered alreadyQueued)', () => {
  const now = new Date().toISOString();
  const running = { state: { status: 'verifying', updatedAt: now }, job: { kind: 'verify', state: 'running', at: now } };

  it('waits for a check that is in flight, as one it saw running for this photo, and ends when it lands', () => {
    expect(alreadyQueuedStep(running, 't1')).toBe('wait');
    expect(alreadyQueuedStep({ state: { status: 'pass' }, job: { kind: 'verify', state: 'queued', at: now } }, 't1')).toBe('wait');
    const wait = { since: T0, sawActive: true, prevVerdictAt: 't1', afterAttachmentId: '2' };
    expect(waitStep(running, wait, T0 + 5000)).toBe('pending');
    expect(waitStep(settled('2', 't2'), wait, T0 + 20000)).toBe('done');
  });

  it('does not wait blind when nothing is in flight and the verdict is unchanged (the 4 minute spin)', () => {
    expect(alreadyQueuedStep(settled('2', 't1'), 't1')).toBe('idle');
    // A verifying status nothing will move on (job already done after it) is not a check in flight.
    const stalled = { state: { status: 'verifying', updatedAt: '2026-12-20T10:00:00.000Z' }, job: { kind: 'verify', state: 'done', at: '2026-12-20T10:00:05.000Z' } };
    expect(alreadyQueuedStep(stalled, 't1')).toBe('idle');
  });

  it('a verdict that changed since the click is already on screen; a failed read still waits (and times out)', () => {
    expect(alreadyQueuedStep(settled('2', 't2'), 't1')).toBe('done');
    expect(alreadyQueuedStep(null, 't1')).toBe('wait');
  });
});

describe('ui-panel verifiableAttachedAfter', () => {
  const photos = { before: { id: '1' }, after: { id: '2', filename: 'ghostline-after-1.jpg', created: '2026-12-10T10:00:00.000Z' } };
  const state = { status: 'baselined', baseline: { before: { attachmentId: '1' } } };

  it('offers the attached after photo', () => {
    expect(verifiableAttachedAfter(state, photos)).toBe(photos.after);
  });

  it('never offers the before photo as the after photo', () => {
    expect(verifiableAttachedAfter(state, { before: { id: '1' }, after: { id: '1' } })).toBeNull();
    expect(verifiableAttachedAfter(state, { before: { id: '1' }, after: null })).toBeNull();
  });

  it('does not offer a photo taken before the work item was reopened (the resolver refuses it)', () => {
    expect(verifiableAttachedAfter({ ...state, reopenedAt: '2026-12-12T10:00:00.000Z' }, photos)).toBeNull();
    expect(verifiableAttachedAfter({ ...state, reopenedAt: '2026-12-12T10:00:00.000Z' }, { ...photos, after: { id: '2' } })).toBeNull();
  });

  it('offers a photo attached after the reopen', () => {
    expect(verifiableAttachedAfter({ ...state, reopenedAt: '2026-12-09T10:00:00.000Z' }, photos)).toBe(photos.after);
  });
});
