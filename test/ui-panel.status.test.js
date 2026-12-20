import { describe, it, expect } from 'vitest';
import { FLAGS, STATUS as BACKEND_STATUS } from '../src/contracts.js';
import {
  STATUS,
  STATUS_META,
  FLAG_TEXT,
  screenFor,
  verificationProgress,
  flagText,
  answerMeta,
  formatConfidence,
  timeAgo,
} from '../static/panel/src/lib/status.js';

describe('ui-panel status mirrors src/contracts.js', () => {
  it('has the same status values', () => {
    expect(STATUS).toEqual(BACKEND_STATUS);
    for (const s of Object.values(BACKEND_STATUS)) expect(STATUS_META[s]).toBeTruthy();
  });
  it('has friendly text for every forensic flag', () => {
    for (const f of Object.values(FLAGS)) expect(FLAG_TEXT[f.code]?.label).toBeTruthy();
  });
});

describe('ui-panel screenFor', () => {
  const baseline = { defectLabel: 'leak', before: { attachmentId: '1' } };
  it('empty without photos', () => {
    expect(screenFor({ state: null, photos: { before: null, after: null } })).toBe('empty');
    expect(screenFor(null)).toBe('empty');
  });
  it('needs-baseline when a before photo exists but no analysis', () => {
    expect(screenFor({ state: null, photos: { before: { id: '1' } } })).toBe('needs-baseline');
  });
  it('baselining while the baseline job runs', () => {
    expect(screenFor({ state: null, photos: { before: { id: '1' } }, job: { kind: 'baseline', state: 'running' } })).toBe(
      'baselining',
    );
  });
  it('baselined', () => {
    expect(screenFor({ state: { status: 'baselined', baseline } })).toBe('baselined');
  });
  it('verifying from status or an active verify job', () => {
    expect(screenFor({ state: { status: 'verifying', baseline } })).toBe('verifying');
    expect(screenFor({ state: { status: 'fail', baseline, verdict: {} }, job: { kind: 'verify', state: 'queued' } })).toBe(
      'verifying',
    );
  });
  it('verdict for terminal statuses', () => {
    for (const s of ['pass', 'fail', 'uncertain', 'override_pass', 'override_fail']) {
      expect(screenFor({ state: { status: s, baseline, verdict: { verdict: 'pass' } } })).toBe('verdict');
    }
  });
});

describe('ui-panel verificationProgress', () => {
  const done = (after, createdAt, status = 'pass') => ({
    state: { status, verdict: { after: { attachmentId: after }, createdAt } },
    job: { kind: 'verify', state: 'done' },
  });
  it('pending while still verifying', () => {
    expect(verificationProgress({ state: { status: 'verifying' } }, {})).toBe('pending');
  });
  it('done when the verdict is for the uploaded photo (ids compared as strings)', () => {
    expect(verificationProgress(done(10042, 't2'), { afterAttachmentId: '10042', prevVerdictAt: 't1' })).toBe('done');
  });
  it('ignores a stale verdict from an earlier attempt', () => {
    expect(verificationProgress(done('1', 't1', 'fail'), { afterAttachmentId: '2', prevVerdictAt: 't1' })).toBe(
      'pending',
    );
  });
  it('done when a new verdict timestamp appears (re-run)', () => {
    expect(verificationProgress(done('1', 't2'), { prevVerdictAt: 't1' })).toBe('done');
  });
  it('done after having seen the job active', () => {
    expect(verificationProgress(done('1', 't1'), { prevVerdictAt: 't1', sawActive: true })).toBe('done');
  });
  it('pending while a job is still queued even if status is terminal', () => {
    expect(
      verificationProgress(
        { state: { status: 'fail', verdict: { createdAt: 't2' } }, job: { kind: 'verify', state: 'queued' } },
        { prevVerdictAt: 't1' },
      ),
    ).toBe('pending');
  });
  it('error when the verify job failed', () => {
    expect(verificationProgress({ state: { status: 'verifying' }, job: { kind: 'verify', state: 'error' } }, {})).toBe(
      'error',
    );
  });
});

describe('ui-panel stalled jobs', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const ago = (min) => new Date(now - min * 60e3).toISOString();
  it('a verifying status whose job died falls back to the previous screen', () => {
    const data = {
      state: { status: 'verifying', updatedAt: ago(30), baseline: { defectLabel: 'leak' } },
      job: { kind: 'verify', state: 'running', at: ago(30) },
      photos: { before: { id: '1' }, after: { id: '2' } },
    };
    expect(screenFor(data, now)).toBe('baselined');
    const withVerdict = { ...data, state: { ...data.state, verdict: { verdict: 'fail' } } };
    expect(screenFor(withVerdict, now)).toBe('verdict');
  });
  it('a fresh verification still shows verifying', () => {
    const data = { state: { status: 'verifying', updatedAt: ago(1), baseline: {} }, job: { kind: 'verify', state: 'queued', at: ago(1) } };
    expect(screenFor(data, now)).toBe('verifying');
  });
  it('a stale baseline job no longer shows baselining', () => {
    const data = { state: null, job: { kind: 'baseline', state: 'running', at: ago(40) }, photos: { before: { id: '1' } } };
    expect(screenFor(data, now)).toBe('needs-baseline');
  });
});

describe('ui-panel formatting', () => {
  it('flagText is friendly and tolerant', () => {
    expect(flagText({ code: 'no_exif', hard: false }).label).toBe('No capture time');
    expect(flagText({ code: 'after_reused_from_other_issue', hard: true, detail: 'FAC-3' })).toMatchObject({
      hard: true,
      detail: 'FAC-3',
    });
    expect(flagText({ code: 'brand_new_check' }).label).toBe('Brand new check');
  });
  it('flagText shows one sentence: the backend detail when it is a full sentence, else the help', () => {
    const gps = 'The after photo was taken 140 m from the before photo. Ghostline allows up to 100 m.';
    const t = flagText({ code: 'gps_mismatch', hard: false, detail: gps });
    expect(t.text).toBe(gps);
    expect(t.text).not.toContain(t.help);
    expect(flagText({ code: 'gps_mismatch', detail: '140 m apart' }).text).toBe('The two photos were taken far apart.');
    expect(flagText({ code: 'no_exif' }).text).toBe('No capture time or location could be read from the photo.');
    expect(flagText({ code: 'after_similar_to_other_issue' }).label).not.toMatch(/ticket/i);
  });
  it('answers and confidence', () => {
    expect(answerMeta('yes').tone).toBe('success');
    expect(answerMeta('no').tone).toBe('danger');
    expect(answerMeta('uncertain').tone).toBe('warning');
    expect(answerMeta(undefined).text).toBe('Not checked');
    expect(formatConfidence(87.4)).toBe('87%');
    expect(formatConfidence(null)).toBe('–');
  });
  it('timeAgo', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(timeAgo('2026-12-17T11:59:50Z', now)).toBe('just now');
    expect(timeAgo('2026-12-17T11:30:00Z', now)).toBe('30 minutes ago');
    expect(timeAgo('2026-12-17T09:00:00Z', now)).toBe('3 hours ago');
    expect(timeAgo('2026-12-17T11:59:00Z', now)).toBe('1 minute ago');
    expect(timeAgo('2026-12-17T11:00:00Z', now)).toBe('1 hour ago');
    expect(timeAgo('2026-12-16T12:00:00Z', now)).toBe('1 day ago');
    expect(timeAgo('2026-12-14T12:00:00Z', now)).toBe('3 days ago');
    expect(timeAgo('garbage', now)).toBe('');
  });
});

describe('ui-panel screenFor with failed jobs', () => {
  const baseline = { defectLabel: 'leak' };
  it('does not spin forever when the verify job errored', () => {
    expect(screenFor({ state: { status: 'verifying', baseline }, job: { kind: 'verify', state: 'error' } })).toBe(
      'baselined',
    );
    expect(
      screenFor({
        state: { status: 'verifying', baseline, verdict: { verdict: 'fail' } },
        job: { kind: 'verify', state: 'error' },
      }),
    ).toBe('verdict');
  });
  it('falls back to needs-baseline when the baseline job errored', () => {
    expect(screenFor({ state: { status: 'none' }, photos: { before: { id: '1' } }, job: { kind: 'baseline', state: 'error' } })).toBe(
      'needs-baseline',
    );
  });
});
