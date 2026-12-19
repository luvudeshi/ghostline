// Verify job: live stage updates on the KVS job record, compared crops persisted, photos fetched once.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ state: new Map(), jobLog: [], order: [] }));

vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(async (k) => db.state.get(k) ?? null),
  setState: vi.fn(async (k, patch) => {
    const next = { status: 'none', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [], ...(db.state.get(k) || {}), ...patch };
    db.state.set(k, next);
    if (patch.verdict) db.order.push('setState:verdict');
    return next;
  }),
  addComment: vi.fn(async () => ({ id: 'c' })),
  linkIssues: vi.fn(async () => {}),
  adfText: vi.fn((p) => ({ type: 'doc', version: 1, content: p })),
}));
vi.mock('../src/pipeline/attachments.js', async () => {
  const real = await vi.importActual('../src/pipeline/attachments.js');
  return { ...real, downloadAttachment: vi.fn(async (id) => Buffer.from(`raw-${id}`)) };
});
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(async (buf) => ({ buffer: Buffer.from(`norm-${buf}`), width: 800, height: 600, mimeType: 'image/jpeg' })),
}));
vi.mock('../src/pipeline/hash.js', () => ({ dhash: vi.fn(async (buf) => (String(buf).includes('raw-100') ? '0000000000000000' : 'ffffffffffffffff')) }));
vi.mock('../src/pipeline/exif.js', () => ({ readExif: vi.fn(async () => ({ capturedAt: null, gps: null })) }));
vi.mock('../src/pipeline/analyze.js', () => ({ analyzeBaseline: vi.fn(), verifyFix: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({
  findRecurrenceCandidates: vi.fn(async () => []),
  confirmRecurrences: vi.fn(async () => []),
  modelSamePlaceConfirmer: vi.fn(() => undefined),
}));
vi.mock('../src/store/kvs.js', () => ({
  indexPhoto: vi.fn(async () => {}),
  listPhotoIndex: vi.fn(async () => []),
  setJob: vi.fn(async (k, v) => {
    await new Promise((r) => setTimeout(r, 1)); // KVS round trip: out-of-order writes would show
    db.jobLog.push(v);
  }),
  getJob: vi.fn(async () => null),
  projectOf: (k) => String(k).split('-')[0],
}));
vi.mock('../src/store/crops.js', () => ({
  saveCrops: vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 2));
    db.order.push('saveCrops');
  }),
}));
vi.mock('../src/store/sql.js', () => ({ calibration: vi.fn(async () => ({ threshold: 70 })), recentReviews: vi.fn(async () => []) }));
vi.mock('../src/jobs/effects.js', async () => {
  const real = await vi.importActual('../src/jobs/effects.js');
  return { ...real, applyVerdictEffects: vi.fn(async () => ({ actions: [], errors: [], evidenceAttachmentId: null })) };
});

import { getIssue } from '../src/pipeline/jira.js';
import { downloadAttachment } from '../src/pipeline/attachments.js';
import { analyzeBaseline, verifyFix } from '../src/pipeline/analyze.js';
import { saveCrops } from '../src/store/crops.js';
import { runVerify } from '../src/jobs/verify.js';

const issue = {
  key: 'FAC-1',
  fields: {
    summary: 'Leak',
    created: '2026-12-01T09:00:00.000Z',
    reporter: { accountId: 'rep' },
    project: { key: 'FAC' },
    attachment: [
      { id: 100, filename: 'leak.jpg', mimeType: 'image/jpeg', created: '2026-12-01T09:01:00.000Z', author: { accountId: 'rep' } },
      { id: 200, filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', created: '2026-12-02T15:00:00.000Z', author: { accountId: 'tech' } },
    ],
    comment: { comments: [] },
  },
};
const baseline = { before: { attachmentId: '100', analysedSize: { width: 800, height: 600 } }, defectLabel: 'leak', defectBox: null, model: 'm', createdAt: 'x' };
const verdict = { verdict: 'pass', confidence: 90, samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes', reasons: [], flags: [], after: { attachmentId: '200' }, model: 'm', createdAt: 'y' };

beforeEach(() => {
  vi.clearAllMocks();
  db.state.clear();
  db.jobLog = [];
  db.order = [];
  getIssue.mockResolvedValue(issue);
  analyzeBaseline.mockResolvedValue(baseline);
  verifyFix.mockImplementation(async ({ onProgress, onCrops }) => {
    onProgress('forensics', {});
    onProgress('same-place', { forensics: { flags: 0, hard: false } });
    onProgress('fixed', { samePlace: 'yes' });
    onCrops({ before: { buffer: Buffer.from('b') }, after: { buffer: Buffer.from('a') } });
    onProgress('claim', { samePlace: 'yes', defectResolved: 'yes' });
    onProgress('deciding', { samePlace: 'yes', defectResolved: 'yes', claimSupported: 'yes' });
    return { ...verdict };
  });
});

describe('verify job live progress', () => {
  it('writes stages in order, ends with done, and stores the crops before the verdict lands', async () => {
    db.state.set('FAC-1', { status: 'baselined', baseline });
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    const stages = db.jobLog.filter((j) => j.stage).map((j) => j.stage);
    expect(stages).toEqual(['forensics', 'same-place', 'fixed', 'claim', 'deciding']);
    const last = db.jobLog.at(-1);
    expect(last).toMatchObject({ kind: 'verify', state: 'done' });
    expect(db.jobLog.find((j) => j.stage === 'claim').partial).toEqual({ samePlace: 'yes', defectResolved: 'yes' });
    expect(db.jobLog.every((j) => j.startedAt === db.jobLog[0].startedAt)).toBe(true);
    expect(saveCrops).toHaveBeenCalledWith('FAC-1', '200', expect.objectContaining({ after: expect.any(Object) }));
    expect(db.order).toEqual(['saveCrops', 'setState:verdict']);
  });

  it('downloads each photo once when the baseline runs inline (before photo reused, after prefetched)', async () => {
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(analyzeBaseline).toHaveBeenCalledTimes(1);
    const ids = downloadAttachment.mock.calls.map((c) => String(c[0])).sort();
    expect(ids).toEqual(['100', '200']);
    const args = verifyFix.mock.calls[0][0];
    expect(args.beforeImage).toBeTruthy();
    expect(args.beforeRef).toMatchObject({ attachmentId: '100', dhash: '0000000000000000' });
    expect(db.jobLog.some((j) => j.stage === 'baseline')).toBe(true);
  });

  it('audit mode writes no job record and stores no crops', async () => {
    db.state.set('FAC-1', { status: 'baselined', baseline });
    verifyFix.mockImplementation(async ({ onProgress, onCrops }) => {
      expect(onProgress).toBeUndefined();
      expect(onCrops).toBeUndefined();
      return { ...verdict };
    });
    const r = await runVerify({ issueKey: 'FAC-1', mode: 'audit' });
    expect(r.ok).toBe(true);
    expect(db.jobLog).toEqual([]);
    expect(saveCrops).not.toHaveBeenCalled();
  });
});

describe('verify job: verdict released before the slow effects', () => {
  it("writes job 'done' right after the verdict is stored, before the evidence card / comment / labels", async () => {
    const { applyVerdictEffects } = await import('../src/jobs/effects.js');
    db.state.set('FAC-1', { status: 'baselined', baseline });
    let jobAtEffects = null;
    applyVerdictEffects.mockImplementationOnce(async () => {
      jobAtEffects = db.jobLog.at(-1);
      return { actions: [], errors: [], evidenceAttachmentId: null };
    });
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(jobAtEffects).toMatchObject({ kind: 'verify', state: 'done' });
    expect(db.state.get('FAC-1').status).toBe('pass');
    expect(db.jobLog.filter((j) => j.state === 'done')).toHaveLength(1);
  });

  it('a stage update arriving after the job finished never puts it back to running', async () => {
    db.state.set('FAC-1', { status: 'baselined', baseline });
    let late = null;
    verifyFix.mockImplementationOnce(async ({ onProgress }) => {
      late = onProgress;
      onProgress('forensics', {});
      return { ...verdict };
    });
    await runVerify({ issueKey: 'FAC-1' });
    late('claim', { samePlace: 'yes' });
    await new Promise((r) => setTimeout(r, 10));
    expect(db.jobLog.at(-1)).toMatchObject({ state: 'done' });
  });

  it('an inline baseline keeps the live verify job record (no kind:baseline writes)', async () => {
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(true);
    expect(db.jobLog.every((j) => j.kind === 'verify')).toBe(true);
    expect(db.jobLog.some((j) => j.stage === 'baseline')).toBe(true);
  });
});

describe('verify timing line (#78)', () => {
  const verifyLines = (spy) => spy.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[ghostline] verify issue='));

  it('logs one summary line on success, with queue wait and stages', async () => {
    const { getJob } = await import('../src/store/kvs.js');
    getJob.mockResolvedValueOnce({ kind: 'verify', state: 'queued', at: new Date(Date.now() - 1500).toISOString() });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    db.state.set('FAC-1', { status: 'baselined', baseline });
    await runVerify({ issueKey: 'FAC-1' });
    const lines = verifyLines(info);
    info.mockRestore();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/issue=FAC-1 mode=live queueWaitMs=(1[5-9]\d\d|[2-9]\d{3}) totalMs=\d+ /);
    expect(lines[0]).toMatch(/stages=load:\d+,forensics:\d+,same-place:\d+,fixed:\d+,claim:\d+,deciding:\d+,effects:\d+ /);
    expect(lines[0]).toMatch(/verdict=pass conf=90 rssMB=\d+$/);
  });

  it('logs one summary line on failure', async () => {
    verifyFix.mockRejectedValueOnce(new Error('boom'));
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.state.set('FAC-1', { status: 'baselined', baseline });
    const r = await runVerify({ issueKey: 'FAC-1' });
    const lines = verifyLines(info);
    info.mockRestore();
    err.mockRestore();
    expect(r.ok).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/queueWaitMs=- .* verdict=ERROR:uncertain /);
  });
});
