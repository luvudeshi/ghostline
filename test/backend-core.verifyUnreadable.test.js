// Verify job (#82): a 0-byte or truncated photo ends the job with a clear 'Unreadable photo' reason,
// never a work item stuck in 'verifying'. Real photoSource / attachments / image; only Jira is mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Jimp, JimpMime } from 'jimp';

const db = vi.hoisted(() => ({ state: new Map(), jobLog: [], files: new Map() }));

vi.mock('../src/pipeline/jira.js', () => {
  const headers = (h = {}) => ({ get: (k) => h[String(k).toLowerCase()] ?? null });
  return {
    route: (strings, ...vals) => ({ value: String.raw({ raw: strings }, ...vals) }),
    ensureJiraOk: async (res, what) => {
      if (!res.ok) throw new Error(`${what} failed: ${res.status}`);
    },
    requestJiraRaw: vi.fn(async (route) => {
      const m = /\/attachment\/(content|thumbnail)\/(\d+)/.exec(route.value);
      const buf = m && m[1] === 'content' ? db.files.get(m[2]) : undefined;
      if (!buf) return { ok: false, status: 404, statusText: 'Not Found', text: async () => '', headers: headers() };
      return { ok: true, status: 200, headers: headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => new Uint8Array(buf).buffer };
    }),
    getIssue: vi.fn(),
    getState: vi.fn(async (k) => db.state.get(k) ?? null),
    setState: vi.fn(async (k, patch) => {
      const next = { status: 'none', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [], ...(db.state.get(k) || {}), ...patch };
      db.state.set(k, next);
      return next;
    }),
    addComment: vi.fn(async () => ({ id: 'c' })),
    linkIssues: vi.fn(async () => {}),
    adfText: vi.fn((p) => ({ type: 'doc', version: 1, content: p })),
  };
});
vi.mock('../src/pipeline/analyze.js', () => ({ analyzeBaseline: vi.fn(), verifyFix: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({
  findRecurrenceCandidates: vi.fn(async () => []),
  confirmRecurrences: vi.fn(async () => []),
  modelSamePlaceConfirmer: vi.fn(() => undefined),
}));
vi.mock('../src/store/kvs.js', () => ({
  indexPhoto: vi.fn(async () => {}),
  listPhotoIndex: vi.fn(async () => []),
  setJob: vi.fn(async (k, v) => void db.jobLog.push(v)),
  getJob: vi.fn(async () => null),
  projectOf: (k) => String(k).split('-')[0],
}));
vi.mock('../src/store/crops.js', () => ({ saveCrops: vi.fn(async () => {}) }));
vi.mock('../src/store/sql.js', () => ({ calibration: vi.fn(async () => ({ threshold: 70 })), recentReviews: vi.fn(async () => []) }));
vi.mock('../src/jobs/effects.js', async () => {
  const real = await vi.importActual('../src/jobs/effects.js');
  return { ...real, applyVerdictEffects: vi.fn(async () => ({ actions: [], errors: [], evidenceAttachmentId: null })) };
});

import { getIssue } from '../src/pipeline/jira.js';
import { analyzeBaseline, verifyFix } from '../src/pipeline/analyze.js';
import { applyVerdictEffects } from '../src/jobs/effects.js';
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
      { id: 200, filename: 'IMG_0042.jpg', mimeType: 'image/jpeg', created: '2026-12-02T15:00:00.000Z', author: { accountId: 'tech' } },
    ],
    comment: { comments: [] },
  },
};
const baseline = { before: { attachmentId: '100', analysedSize: { width: 64, height: 48 } }, defectLabel: 'leak', defectBox: null, model: 'm', createdAt: 'x' };

let JPEG;
beforeEach(async () => {
  vi.clearAllMocks();
  db.state.clear();
  db.jobLog = [];
  db.files.clear();
  JPEG ??= await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).getBuffer(JimpMime.jpeg, { quality: 80 });
  getIssue.mockResolvedValue(issue);
  analyzeBaseline.mockResolvedValue(baseline);
});

const expectSettledUnreadable = (r, detail) => {
  expect(r.ok).toBe(false);
  const state = db.state.get('FAC-1');
  expect(state.status).toBe('uncertain'); // never left in 'verifying'
  expect(state.verdict.reasons).toEqual([expect.stringMatching(new RegExp(`^Unreadable photo: ${detail}.*\\. Upload a JPEG or PNG photo and verify the fix again\\.$`))]);
  expect(db.jobLog.at(-1)).toMatchObject({ kind: 'verify', state: 'error', error: expect.stringMatching(/Unreadable photo:/) });
  expect(verifyFix).not.toHaveBeenCalled();
};

describe('verify job: unreadable photos finish the job', () => {
  it("a 0-byte AFTER photo ends 'uncertain' with an 'Unreadable photo' reason", async () => {
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline });
    db.files.set('100', JPEG);
    db.files.set('200', Buffer.alloc(0));
    const r = await runVerify({ issueKey: 'FAC-1' });
    expectSettledUnreadable(r, 'IMG_0042\\.jpg is empty \\(0 bytes\\)');
  });

  it("a truncated AFTER JPEG with no Jira thumbnail ends 'uncertain' with an 'Unreadable photo' reason", async () => {
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline });
    db.files.set('100', JPEG);
    db.files.set('200', JPEG.subarray(0, Math.floor(JPEG.length / 2)));
    const r = await runVerify({ issueKey: 'FAC-1' });
    expectSettledUnreadable(r, 'IMG_0042\\.jpg could not be read; it may be truncated or damaged');
  });

  it('a 0-byte BEFORE photo during the inline baseline also settles the job', async () => {
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'none' });
    db.files.set('100', Buffer.alloc(0));
    db.files.set('200', JPEG);
    const r = await runVerify({ issueKey: 'FAC-1' });
    expectSettledUnreadable(r, 'leak\\.jpg is empty \\(0 bytes\\)');
    expect(applyVerdictEffects).not.toHaveBeenCalled();
  });

  it('a HEIC BEFORE photo Jira has no preview for names the photo instead of asking for a reviewer', async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'), Buffer.alloc(64, 7)]);
    const attachment = [{ ...issue.fields.attachment[0], filename: 'IMG_0002.HEIC', mimeType: 'image/heic' }, issue.fields.attachment[1]];
    getIssue.mockResolvedValue({ ...issue, fields: { ...issue.fields, attachment } });
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'none' });
    db.files.set('100', heic);
    db.files.set('200', JPEG);
    const r = await runVerify({ issueKey: 'FAC-1' });
    expectSettledUnreadable(r, 'IMG_0002\\.HEIC could not be read, and Jira has no preview of it');
    expect(db.state.get('FAC-1').verdict.reasons[0]).not.toMatch(/reviewer/);
  });

  it('a WebP AFTER photo Jira has no preview for names the photo', async () => {
    const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(64, 1)]);
    const attachment = [issue.fields.attachment[0], { ...issue.fields.attachment[1], filename: 'PXL_0001.webp', mimeType: 'image/webp' }];
    getIssue.mockResolvedValue({ ...issue, fields: { ...issue.fields, attachment } });
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline });
    db.files.set('100', JPEG);
    db.files.set('200', webp);
    const r = await runVerify({ issueKey: 'FAC-1' });
    expectSettledUnreadable(r, 'PXL_0001\\.webp could not be read, and Jira has no preview of it');
  });

  it('other failures keep the generic reason', async () => {
    db.state.set('FAC-1', { status: 'verifying', priorStatus: 'baselined', baseline });
    db.files.set('100', JPEG);
    db.files.set('200', JPEG);
    verifyFix.mockRejectedValue(new Error('boom'));
    const r = await runVerify({ issueKey: 'FAC-1' });
    expect(r.ok).toBe(false);
    expect(db.state.get('FAC-1').verdict.reasons).toEqual(['Automatic verification failed (boom). A reviewer needs to check this fix.']);
  });
});
