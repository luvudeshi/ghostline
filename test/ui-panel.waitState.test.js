// Panel verify state machine: one poll of the check the panel waits for (static/panel/src/App.jsx), and
// whether an after photo already on a reopened work item may still be offered for "Verify attached photo".
import { describe, it, expect } from 'vitest';
import { POLL_TIMEOUT_MS, waitStep, verifiableAttachedAfter } from '../static/panel/src/lib/status.js';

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
