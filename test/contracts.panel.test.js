// Contract tests: the issue panel resolver/verify job <-> static/panel UI. Each case calls the real
// backend code with mocked Jira and asserts the fields the panel UI reads (and how the UI's own lib
// interprets them), so the mock bridge and the real backend cannot drift apart unnoticed.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  db: new Map(),
  requestJira: vi.fn(),
  enqueueVerify: vi.fn(),
  readCrops: vi.fn(),
  uploadAttachment: vi.fn(),
  getIssue: vi.fn(),
  verifyFix: vi.fn(),
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
// Jira issue property with the real shallow-merge semantics of src/pipeline/jira.js setState.
vi.mock('../src/pipeline/jira.js', () => {
  const empty = () => ({ status: 'none', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [] });
  return {
    getIssue: m.getIssue,
    getState: vi.fn(async (k) => m.db.get(k) ?? null),
    setState: vi.fn(async (k, patch) => {
      const next = { ...empty(), ...(m.db.get(k) || {}), ...patch, updatedAt: new Date().toISOString() };
      m.db.set(k, next);
      return next;
    }),
    transitionToDone: vi.fn(),
    addComment: vi.fn(async () => ({ id: 'c' })),
    linkIssues: vi.fn(async () => {}),
    adfText: vi.fn((p) => ({ type: 'doc', version: 1, content: p })),
  };
});
vi.mock('../src/pipeline/attachments.js', async (orig) => ({
  ...(await orig()),
  uploadAttachment: m.uploadAttachment,
  downloadAttachment: vi.fn(async (id) => Buffer.from(`raw-${id}`)),
}));
vi.mock('../src/pipeline/image.js', () => ({
  normalize: vi.fn(async (buf) => ({ buffer: Buffer.from(`norm-${buf}`), width: 800, height: 600, mimeType: 'image/jpeg' })),
  toDataUrl: vi.fn(),
}));
vi.mock('../src/pipeline/hash.js', () => ({ dhash: vi.fn(async () => 'ffffffffffffffff') }));
vi.mock('../src/pipeline/exif.js', () => ({ readExif: vi.fn(async () => ({ capturedAt: null, gps: null, make: null, model: null })) }));
vi.mock('../src/pipeline/analyze.js', async (orig) => ({ ...(await orig()), analyzeBaseline: vi.fn(), verifyFix: m.verifyFix }));
vi.mock('../src/pipeline/recurrence.js', () => ({
  findRecurrenceCandidates: vi.fn(async () => []),
  confirmRecurrences: vi.fn(async () => []),
  modelSamePlaceConfirmer: vi.fn(() => undefined),
}));
vi.mock('../src/store/kvs.js', () => ({
  indexPhoto: vi.fn(async () => {}),
  listPhotoIndex: vi.fn(async () => []),
  setJob: vi.fn(async () => {}),
  getJob: vi.fn(async () => null),
  projectOf: (k) => String(k).split('-')[0],
}));
vi.mock('../src/store/sql.js', () => ({ calibration: vi.fn(async () => ({ threshold: 70 })), recentReviews: vi.fn(async () => []) }));
vi.mock('../src/store/crops.js', () => ({ getCrops: m.readCrops, saveCrops: vi.fn(async () => {}) }));
vi.mock('../src/jobs/enqueue.js', () => ({ enqueueBaseline: vi.fn(), enqueueVerify: m.enqueueVerify }));
// Who captured the after photo is kept in KVS before the upload (#338); its own test is test/security.capturer.test.js.
vi.mock('../src/security/capturer.js', async (orig) => ({ ...(await orig()), recordCapturer: vi.fn(async () => true) }));
vi.mock('../src/jobs/effects.js', async (orig) => ({ ...(await orig()), applyVerdictEffects: vi.fn(async () => ({ actions: [], errors: [], evidenceAttachmentId: null })) }));

const { panelResolver } = await import('../src/resolvers/panel.js');
const { runVerify } = await import('../src/jobs/verify.js');
const ui = await import('../static/panel/src/lib/status.js');

const KEY = 'FAC-7';
const call = (functionKey, payload) =>
  panelResolver({ call: { functionKey, payload }, context: { extension: { issue: { key: KEY } } } }, { principal: { accountId: 'me' } });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const att = (id, filename, created, author = 'rep') => ({ id, filename, mimeType: 'image/jpeg', size: 1000, created, author: { accountId: author } });
const issue = (attachments) => ({
  key: KEY,
  fields: {
    summary: 'Leak',
    created: '2026-12-01T10:00:00.000Z',
    reporter: { accountId: 'rep' },
    project: { key: 'FAC' },
    status: { statusCategory: { key: 'indeterminate' } },
    attachment: attachments,
    comment: { comments: [] },
  },
});
const baseline = { before: { attachmentId: '1', analysedSize: { width: 800, height: 600 } }, defectLabel: 'leak', defectBox: { x1: 1, y1: 1, x2: 50, y2: 50 } };
const modelVerdict = (after, extra = {}) => ({
  verdict: 'pass',
  confidence: 90,
  samePlace: 'yes',
  defectResolved: 'yes',
  claimSupported: 'yes',
  reasons: ['dry'],
  flags: [],
  afterRegionBox: null,
  remainingDefectBox: null,
  after: { attachmentId: after },
  resolutionComment: 'fixed',
  model: 'claude-opus-5-5',
  createdAt: new Date().toISOString(),
  analysis: { afterCropRegion: { x1: 0, y1: 0, x2: 10, y2: 10 }, models: ['claude-opus-5-5'], unanswered: {} },
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.db.clear();
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });
    }
    return jsonRes({}, 404);
  });
});

describe('F1 getState.state.review belongs to the verdict it overrode', () => {
  it('a new verdict for a new after photo clears an old reviewer decision (and the UI ignores a stale one)', async () => {
    m.getIssue.mockResolvedValue(
      issue([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'ghostline-after-2.jpg', '2026-12-02T10:00:00Z', 'tech'), att('3', 'ghostline-after-3.jpg', '2026-12-03T10:00:00Z', 'tech')]),
    );
    m.db.set(KEY, {
      status: 'override_fail',
      baseline,
      verdict: modelVerdict('2', { verdict: 'uncertain' }),
      review: { decision: 'reject', note: 'still dripping', at: '2026-12-02T12:00:00.000Z' },
    });
    m.verifyFix.mockResolvedValue(modelVerdict('3'));
    const r = await runVerify({ issueKey: KEY, afterAttachmentId: '3' });
    expect(r.ok).toBe(true);
    const res = await call('getState');
    expect(res.state.status).toBe('pass');
    expect(res.state.review).toBeNull();
    // UI safety net for properties written before the fix: a review only counts on an override status.
    expect(ui.currentReview({ status: 'pass', review: { decision: 'reject' } })).toBeNull();
    expect(ui.currentReview({ status: 'override_fail', review: { decision: 'reject' } })).toEqual({ decision: 'reject' });
  });

  it('the job failure path clears it too', async () => {
    m.getIssue.mockResolvedValue(issue([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('3', 'ghostline-after-3.jpg', '2026-12-03T10:00:00Z', 'tech')]));
    m.db.set(KEY, { status: 'override_pass', baseline, verdict: modelVerdict('2'), review: { decision: 'approve', at: 'x' } });
    m.verifyFix.mockRejectedValue(new Error('boom'));
    await runVerify({ issueKey: KEY, afterAttachmentId: '3' });
    expect(m.db.get(KEY)).toMatchObject({ status: 'uncertain', review: null });
  });
});

describe('F2/F3 unasked questions are not "Unsure" in the UI', () => {
  it('the job failure verdict (model none, no analysis) reads as not checked, never Unsure', async () => {
    m.getIssue.mockResolvedValue(issue([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('3', 'ghostline-after-3.jpg', '2026-12-03T10:00:00Z', 'tech')]));
    m.db.set(KEY, { status: 'baselined', baseline });
    m.verifyFix.mockRejectedValue(new Error('boom'));
    await runVerify({ issueKey: KEY, afterAttachmentId: '3' });
    const { state } = await call('getState');
    for (const q of ui.QUESTIONS) {
      expect(state.verdict[q.key]).toBe('uncertain'); // the stored placeholder
      expect(ui.verdictAnswer(state.verdict, q.key).tone).toBe('neutral');
    }
    expect(ui.verdictAnswer(state.verdict, 'claimSupported').text).toBe('No resolution comment to check');
  });

  it('analysis.unanswered decides; answered questions keep their answer', () => {
    const v = modelVerdict('3', {
      verdict: 'fail',
      samePlace: 'no',
      defectResolved: 'uncertain',
      claimSupported: 'uncertain',
      analysis: { afterCropRegion: null, models: ['m'], unanswered: { defectResolved: 'different-place', claimSupported: 'no-comment' } },
    });
    expect(ui.verdictAnswer(v, 'samePlace')).toMatchObject({ tone: 'danger', text: 'No' });
    expect(ui.verdictAnswer(v, 'defectResolved')).toMatchObject({ tone: 'neutral', text: 'Not needed: a different place' });
    expect(ui.verdictAnswer(v, 'claimSupported')).toMatchObject({ tone: 'neutral', text: 'No resolution comment to check' });
    // A real "uncertain" from the model stays Unsure.
    expect(ui.verdictAnswer(modelVerdict('3', { defectResolved: 'uncertain' }), 'defectResolved')).toMatchObject({ tone: 'warning' });
  });

  it('older verdicts without analysis.unanswered: hard flag, no comment and no model are derived', () => {
    const hard = { samePlace: 'uncertain', defectResolved: 'uncertain', claimSupported: 'uncertain', flags: [{ code: 'x', hard: true }], analysis: { models: [] } };
    expect(ui.hardFlagsOf(hard)).toHaveLength(1);
    expect(ui.notAskedReason(hard, 'samePlace')).toBe('photo-check-failed');
    const noComment = { samePlace: 'yes', defectResolved: 'yes', claimSupported: 'uncertain', flags: [], resolutionComment: null, analysis: { models: ['m'] } };
    expect(ui.notAskedReason(noComment, 'claimSupported')).toBe('no-comment');
    expect(ui.notAskedReason(noComment, 'samePlace')).toBeNull();
    const noKey = { samePlace: 'uncertain', defectResolved: 'uncertain', claimSupported: 'uncertain', flags: [], resolutionComment: 'x', analysis: { models: [] } };
    expect(ui.notAskedReason(noKey, 'defectResolved')).toBe('model-unavailable');
  });
});

describe('F5 requestVerify on a reviewer-decided after photo', () => {
  it('is refused by the resolver (so the panel hides "Verify fix again" on override statuses)', async () => {
    m.getIssue.mockResolvedValue(issue([att('1', 'leak.jpg', '2026-12-01T10:01:00Z'), att('2', 'ghostline-after-2.jpg', '2026-12-02T10:00:00Z', 'tech')]));
    m.db.set(KEY, { status: 'override_pass', baseline, verdict: modelVerdict('2', { verdict: 'uncertain' }), review: { decision: 'approve' } });
    const res = await call('requestVerify', { afterAttachmentId: '2' });
    expect(res.error).toMatch(/reviewer already decided/);
    expect(m.enqueueVerify).not.toHaveBeenCalled();
  });
});

describe('F6 getCrops after a failed re-run', () => {
  const stored = {
    before: { b64: 'AA', width: 10, height: 10, region: { x1: 0, y1: 0, x2: 10, y2: 10 } },
    after: { b64: 'BB', width: 10, height: 10, region: { x1: 0, y1: 0, x2: 10, y2: 10 } },
    createdAt: 'old',
  };
  it('returns no crops when the current verdict is the job failure verdict (no analysis), with or without `after`', async () => {
    m.readCrops.mockResolvedValue(stored);
    m.db.set(KEY, { status: 'uncertain', verdict: { verdict: 'uncertain', model: 'none', after: { attachmentId: '3' } } });
    expect(await call('getCrops', { afterAttachmentId: '3' })).toEqual({ crops: null });
    m.db.set(KEY, { status: 'uncertain', verdict: { verdict: 'uncertain', model: 'none', after: null } });
    expect(await call('getCrops', { afterAttachmentId: '3' })).toEqual({ crops: null });
  });
  it('still returns crops for a verdict whose analysis compared close-ups', async () => {
    m.readCrops.mockResolvedValue(stored);
    m.db.set(KEY, { status: 'pass', verdict: modelVerdict('3') });
    const res = await call('getCrops', { afterAttachmentId: '3' });
    expect(res.crops.afterAttachmentId).toBe('3');
  });
});

describe('F7 uploadAfterPhoto when the queue push fails', () => {
  it('returns the attachment id (queued:false) instead of { error }, so the panel never re-uploads', async () => {
    m.getIssue.mockResolvedValue(issue([att('1', 'leak.jpg', '2026-12-01T10:01:00Z')]));
    m.db.set(KEY, { status: 'baselined', baseline });
    m.uploadAttachment.mockResolvedValue({ id: 55 });
    m.enqueueVerify.mockRejectedValueOnce(new Error('rate limited'));
    const res = await call('uploadAfterPhoto', { base64: Buffer.from('jpegbytes').toString('base64'), mimeType: 'image/jpeg', source: 'camera' });
    expect(res.error).toBeUndefined();
    expect(res).toMatchObject({ attachmentId: '55', queued: false });
    // The raw failure stays in the log: the person reads a plain sentence, and the panel adds the next step.
    expect(res.queueError).toBe("The photo is attached, but Ghostline couldn't start the check.");
    // The status was restored, and the capture record still names the attached photo.
    expect(m.db.get(KEY)).toMatchObject({ status: 'baselined', capture: { attachmentId: '55' } });
  });
});
