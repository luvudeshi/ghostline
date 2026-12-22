// #503, the panel items: a replaced before photo no longer dead-ends the panel (2), "413" in a work item key is
// not "too large" (8), the timer keeps the check's own start (13), "Verify fix again" only for people who may
// use it (15), a newer attached photo can be verified from the verdict screen (19), no "Unsure, 0%" for a check
// that never ran (20), the sidebar says what to do next (21), HEIC advice only for HEIC files (22).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@forge/bridge', () => ({ invoke }));

import { call } from '../static/panel/src/api.js';
import { certaintyMeasured, checkStartedAt, screenFor, uncheckedAfter, verdictNextStep } from '../static/panel/src/lib/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, 'static/panel/src', p), 'utf8');
const NOW = Date.parse('2026-12-21T12:00:00Z');

beforeEach(() => {
  invoke.mockReset();
});

describe('2: the before photo was removed after it was read', () => {
  const baseline = { before: { attachmentId: '1' } };
  const data = (status, extra = {}) => ({
    state: { status, baseline, verdict: status === 'baselined' ? null : { verdict: 'fail', after: { attachmentId: '2' } } },
    photos: { before: { id: '9' } },
    beforeMissing: true,
    ...extra,
  });

  it('offers to read the replacement, or asks for a before photo', () => {
    expect(screenFor(data('baselined'), NOW)).toBe('needs-baseline');
    expect(screenFor(data('fail'), NOW)).toBe('needs-baseline');
    expect(screenFor(data('baselined', { photos: { before: null } }), NOW)).toBe('empty');
    const job = { kind: 'baseline', state: 'running', at: new Date(NOW).toISOString() };
    expect(screenFor(data('baselined', { job }), NOW)).toBe('baselining');
  });

  it('keeps the record of a verified or closed work item', () => {
    expect(screenFor(data('pass'), NOW)).toBe('verdict');
    expect(screenFor(data('fail', { issueStatusCategory: 'done' }), NOW)).toBe('verdict');
    // A pass that lost its after photo needs a new one, so it needs a before photo to line up with.
    expect(screenFor(data('pass', { afterMissing: true }), NOW)).toBe('needs-baseline');
  });

  it('a before photo that is still attached changes nothing', () => {
    expect(screenFor({ ...data('baselined'), beforeMissing: false }, NOW)).toBe('baselined');
  });
});

describe('8: "413" in a message', () => {
  it('a sentence about FAC-413 is shown as it is', async () => {
    const error = "Work item FAC-413 wasn't found, or you don't have access to it.";
    invoke.mockResolvedValue({ error });
    await expect(call('getState')).rejects.toThrow(error);
    invoke.mockRejectedValue(new Error('No access to FAC-413'));
    await expect(call('getState')).rejects.toThrow('No access to FAC-413');
  });

  it('a 413 from the bridge still reads as too large', async () => {
    invoke.mockRejectedValue(new Error('Request failed with status 413'));
    await expect(call('uploadAfterPhoto')).rejects.toThrow(/too large to send/);
  });
});

describe('13: the timer of a check that was already running', () => {
  it('counts from the start of the job, never from the future', () => {
    expect(checkStartedAt({ startedAt: '2026-12-21T11:58:00Z', at: '2026-12-21T11:59:50Z' }, NOW)).toBe(NOW - 120000);
    expect(checkStartedAt({ at: '2026-12-21T11:59:00Z' }, NOW)).toBe(NOW - 60000);
    expect(checkStartedAt({ startedAt: '2026-12-21T12:05:00Z' }, NOW)).toBe(NOW);
    expect(checkStartedAt(null, NOW)).toBe(NOW);
    expect(src('App.jsx')).toContain('since: checkStartedAt(data?.job)');
  });
});

describe('15 and 19: what the verdict screen offers', () => {
  const state = { status: 'fail', baseline: { before: { attachmentId: '1' } }, verdict: { after: { attachmentId: '2', created: '2026-12-10T10:00:00Z' } } };
  const photos = { before: { id: '1' }, after: { id: '2' } };

  it('"Verify fix again" is hidden from people the server refuses', () => {
    expect(src('App.jsx')).toContain('canRerun={data.canRerun !== false}');
    expect(src('components/VerdictCard.jsx')).toContain('{isOverride || afterGone || !canRerun ? null : (');
  });

  it('a newer attached photo can be verified; the judged, an older or a pre-reopen one is not offered', () => {
    const newer = { id: '3', filename: 'b.jpg', created: '2026-12-11T10:00:00Z' };
    expect(uncheckedAfter(state, photos, newer)).toBe(newer);
    expect(uncheckedAfter(state, photos, { id: '2', created: '2026-12-10T10:00:00Z' })).toBeNull();
    expect(uncheckedAfter(state, photos, { id: '4', created: '2026-12-09T10:00:00Z' })).toBeNull();
    expect(uncheckedAfter({ ...state, reopenedAt: '2026-12-12T10:00:00Z' }, photos, newer)).toBeNull();
    expect(uncheckedAfter(state, photos, null)).toBeNull();
    expect(src('components/VerdictCard.jsx')).toMatch(/onRerun\(newerAfter\.id\)\}>\s*Verify attached photo/);
  });
});

describe('20: certainty only when the model judged the photos', () => {
  it('a placeholder 0 is not a measured result', () => {
    expect(certaintyMeasured({ model: 'none', confidence: 0 })).toBe(false);
    expect(certaintyMeasured({ model: 'claude-x', analysis: { models: [] }, confidence: 0 })).toBe(false);
    expect(certaintyMeasured({ model: 'claude-x', analysis: null, confidence: 0 })).toBe(false);
    expect(certaintyMeasured({ model: 'claude-x', flags: [{ code: 'x', hard: true }], confidence: 99 })).toBe(false);
    expect(certaintyMeasured({ model: 'claude-x', analysis: { models: ['claude-x'] }, confidence: 91 })).toBe(true);
    expect(certaintyMeasured({ model: 'claude-x', confidence: 91 })).toBe(true);
    expect(src('components/VerdictCard.jsx')).toContain('certaintyMeasured(verdict) && !isOverride');
    expect(src('components/ContextView.jsx')).toContain('certaintyMeasured(answered)');
  });
});

describe('21: the sidebar on a settled verdict', () => {
  it('says what to do next, and nothing on a closed or verified item', () => {
    expect(verdictNextStep('fail')).toBe('Open the Ghostline panel to capture a new after photo.');
    expect(verdictNextStep('override_fail')).toBe(verdictNextStep('fail'));
    expect(verdictNextStep('uncertain')).toMatch(/^Waiting for a reviewer\./);
    expect(verdictNextStep('pass')).toBeNull();
    expect(verdictNextStep('fail', { done: true })).toBeNull();
    expect(src('components/ContextView.jsx')).toContain(': verdictNextStep(status,');
  });
});

describe('22: a photo that can’t be opened', () => {
  it('mentions HEIC only for a HEIC file', () => {
    const picker = src('components/capture/FilePicker.jsx');
    const isHeic = new Function(`${picker.match(/const isHeic = .*;/)[0]} return isHeic;`)();
    expect(isHeic({ type: 'image/heic', name: 'a' })).toBe(true);
    expect(isHeic({ type: '', name: 'IMG_1.HEIC' })).toBe(true);
    expect(isHeic({ type: 'image/jpeg', name: 'a.jpg' })).toBe(false);
    expect(picker).toContain('? unreadablePhotoText(file)');
  });
});
