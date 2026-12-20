// Teamwork Graph wiring in shared code paths: the verify job's effects and the reviewer decision
// republish the evidence document, and a failing publish never changes their outcome.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  publishEvidence: vi.fn(async () => ({ ok: true, objectId: 'ghostline-evidence-1' })),
  store: new Map(),
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(async (k, p) => p),
    searchJql: vi.fn(),
    addComment: vi.fn(async () => ({ id: 'c1' })),
    addLabels: vi.fn(async () => {}),
    removeLabels: vi.fn(async () => {}),
    transitionToDone: vi.fn(),
    requestJiraRaw: vi.fn(),
    route: (s, ...v) => s.reduce((a, x, i) => a + x + (i < v.length ? v[i] : ''), ''),
    adfText: (paras) => ({ type: 'doc', version: 1, paras }),
  },
  sql: {
    ensureSchema: vi.fn(async () => {}),
    recordReview: vi.fn(async () => {}),
    recentReviews: vi.fn(async () => []),
    calibration: vi.fn(async () => ({ threshold: 74, agreementRate: 0.72, total: 9 })),
    createAuditRun: vi.fn(),
    updateAuditRun: vi.fn(async () => ({})),
    getLatestAuditRun: vi.fn(async () => null),
    getAuditRun: vi.fn(),
    addAuditItem: vi.fn(async () => {}),
    listAuditItems: vi.fn(async () => []),
  },
  kvs: { getJob: vi.fn(), setJob: vi.fn(async () => {}), updateIssuePhotoStatus: vi.fn(async () => 1) },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('@forge/events', () => ({ Queue: class { push() { return { jobId: 'j' }; } } }));
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k) => m.store.get(k)),
    set: vi.fn(async (k, v) => void m.store.set(k, v)),
    delete: vi.fn(async (k) => void m.store.delete(k)),
  },
}));
vi.mock('../src/graph/publish.js', async (orig) => ({ ...(await orig()), publishEvidence: m.publishEvidence }));
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/store/sql.js', () => m.sql);
vi.mock('../src/store/kvs.js', () => m.kvs);
vi.mock('../src/jobs/verify.js', () => ({ runVerify: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));
vi.mock('../src/pipeline/attachments.js', () => ({
  downloadAttachment: vi.fn(async (id) => Buffer.from(`img-${id}`)),
  uploadAttachment: vi.fn(async (key, filename) => ({ id: '999', filename })),
}));
vi.mock('../src/pipeline/image.js', () => ({ sideBySide: vi.fn(async () => Buffer.from('png')), normalize: vi.fn(), toDataUrl: vi.fn() }));

const { applyVerdictEffects } = await import('../src/jobs/effects.js');
const { auditResolver } = await import('../src/resolvers/audit.js');
const { CONNECTION_KEY, STATS_KEY } = await import('../src/graph/connection.js');
const { sealOf } = await import('../src/security/stateSeal.js');

const call = (functionKey, payload) => auditResolver({ call: { functionKey, payload }, context: {} }, { principal: { accountId: 'acc-rev' } });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const allow = (perms) => jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });

const verdictState = (over = {}) => ({
  status: 'pass',
  baseline: { before: { attachmentId: '100', analysedSize: { width: 1000, height: 750 } }, defectLabel: 'oil leak', defectBox: { x1: 1, y1: 1, x2: 9, y2: 9 } },
  verdict: {
    verdict: 'pass',
    confidence: 91,
    samePlace: 'yes',
    defectResolved: 'yes',
    claimSupported: 'yes',
    reasons: ['dry'],
    flags: [],
    afterRegionBox: { x1: 2, y1: 2, x2: 8, y2: 8 },
    after: { attachmentId: '200', analysedSize: { width: 800, height: 600 } },
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.store.clear();
  m.publishEvidence.mockImplementation(async () => ({ ok: true, objectId: 'ghostline-evidence-1' }));
  m.requestJira.mockImplementation(async () => allow(['BROWSE_PROJECTS', 'EDIT_ISSUES', 'ADMINISTER_PROJECTS']));
});

describe('applyVerdictEffects -> Teamwork Graph', () => {
  it('publishes the verdict with the uploaded evidence attachment id', async () => {
    const state = verdictState();
    const r = await applyVerdictEffects('FAC-1', state, { attachmentIds: ['100', '200'] });
    expect(r.evidenceAttachmentId).toBe('999');
    expect(m.publishEvidence).toHaveBeenCalledTimes(1);
    expect(m.publishEvidence).toHaveBeenCalledWith('FAC-1', { ...state, verdict: { ...state.verdict, evidenceAttachmentId: '999' } });
  });

  it('a rejecting or erroring publish leaves actions and errors unchanged', async () => {
    const baseline = await applyVerdictEffects('FAC-1', verdictState(), { attachmentIds: ['100', '200'] });
    m.publishEvidence.mockRejectedValueOnce(new Error('graph down'));
    const rejected = await applyVerdictEffects('FAC-1', verdictState(), { attachmentIds: ['100', '200'] });
    m.publishEvidence.mockResolvedValueOnce({ error: 'forbidden' });
    const errored = await applyVerdictEffects('FAC-1', verdictState(), { attachmentIds: ['100', '200'] });
    for (const r of [rejected, errored]) {
      expect(r.actions).toEqual(baseline.actions);
      expect(r.errors).toEqual(baseline.errors);
      expect(r.evidenceAttachmentId).toBe('999');
    }
  });
});

describe('submitReview -> Teamwork Graph', () => {
  // The app's own seal (src/security/stateSeal.js, KVS seal:<KEY>): a review only touches a record the app wrote.
  const sealFor = (key, state) => m.store.set(`seal:${key}`, { ...sealOf(state), at: '2026-12-01T00:00:00.000Z' });
  // A review needs the work item itself (#354): who is assigned, its photos, whether it is closed.
  beforeEach(() => m.jira.getIssue.mockResolvedValue({ id: '10004', key: 'FAC-4', fields: { assignee: null, attachment: [], labels: [], project: { key: 'FAC' } } }));

  it('republishes with the override status and review, capped by a timeout', async () => {
    const state = verdictState({ status: 'uncertain', verdict: { ...verdictState().verdict, verdict: 'uncertain', confidence: 60 } });
    m.jira.getState.mockResolvedValue(state);
    sealFor('FAC-4', state);
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: 'ok' });
    expect(res).toEqual({ ok: true, status: 'override_pass' });
    expect(m.publishEvidence).toHaveBeenCalledWith(
      'FAC-4',
      {
        ...state,
        status: 'override_pass',
        review: { reviewerAccountId: 'acc-rev', decision: 'approve', note: 'ok', at: expect.any(String) },
      },
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
    expect(m.publishEvidence.mock.calls[0][2].timeoutMs).toBeLessThanOrEqual(10000);
  });

  it('a failing publish does not fail the review', async () => {
    m.jira.getState.mockResolvedValue(verdictState({ status: 'fail' }));
    sealFor('FAC-4', verdictState({ status: 'fail' }));
    m.publishEvidence.mockRejectedValueOnce(new Error('graph down'));
    // doneBlocked (the Done gate's state) is covered in backend-surface.audit.test.js.
    expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'reject', note: '' })).toEqual(expect.objectContaining({ ok: true, status: 'override_fail' }));
  });
});

describe('getGraphStatus resolver', () => {
  it('filters error details by the caller permissions', async () => {
    m.store.set(CONNECTION_KEY, { connectionId: 'c1', name: 'Ghostline' });
    m.store.set(STATS_KEY, { lastIssueKey: 'HR-1', lastError: 'HR-1: secret summary rejected', lastErrorIssueKey: 'HR-1', lastErrorAt: '2026-12-01T00:00:00Z' });
    m.requestJira.mockImplementation(async () => jsonRes({ permissions: {} }));
    const s = await call('getGraphStatus', {});
    expect(s.connected).toBe(true);
    expect(s.lastIssueKey).toBeNull();
    expect(s.lastError).not.toContain('secret');
  });
});
