// Contract tests: dashboard gadget resolver <-> static/gadget UI (FixRateView / Worst). Real resolver,
// mocked Jira (JQL + issue property) and SQL; asserts the fields the gadget reads.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  state: new Map(),
  runs: [],
  items: new Map(),
  jira: {},
  sql: {},
  photo: { downloadAttachmentDecodable: vi.fn() },
  image: { normalize: vi.fn(), toDataUrl: vi.fn(() => 'data:image/jpeg;base64,AA'), crop: vi.fn() },
}));
Object.assign(m.jira, {
  searchJql: vi.fn(),
  requestJiraRaw: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ count: 4 }) })),
  route: (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (vals[i] ?? ''), '') }),
  getIssue: vi.fn(),
  getState: vi.fn(async (k) => m.state.get(k) ?? null),
  setState: vi.fn(),
  addComment: vi.fn(),
  addLabels: vi.fn(),
  removeLabels: vi.fn(),
  transitionToDone: vi.fn(),
  adfText: vi.fn(),
});
Object.assign(m.sql, {
  ensureSchema: vi.fn(async () => {}),
  // Newest first, like ORDER BY started_at DESC; { state } filters.
  getLatestAuditRun: vi.fn(async (pk, { state = null } = {}) => m.runs.find((r) => !state || r.state === state) ?? null),
  listAuditItems: vi.fn(async (id) => m.items.get(id) ?? []),
  getAuditItem: vi.fn(async (id, key) => (m.items.get(id) ?? []).find((i) => i.issueKey === key) ?? null),
  recordReview: vi.fn(),
  recentReviews: vi.fn(),
  calibration: vi.fn(),
  createAuditRun: vi.fn(),
  updateAuditRun: vi.fn(),
  getAuditRun: vi.fn(),
  addAuditItem: vi.fn(),
});

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (vals[i] ?? ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('@forge/events', () => ({ Queue: class { push() {} } }));
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/store/sql.js', () => m.sql);
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn(), setJob: vi.fn(), updateIssuePhotoStatus: vi.fn() }));
vi.mock('../src/jobs/verify.js', () => ({ runVerify: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));
vi.mock('../src/pipeline/image.js', () => m.image);
vi.mock('../src/pipeline/photoSource.js', () => m.photo);

const { gadgetResolver } = await import('../src/resolvers/gadget.js');
const call = (functionKey, payload) => gadgetResolver({ call: { functionKey, payload }, context: {} }, {});
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const done = (n, assignee = 'Ana') => ({ key: `FAC-${n}`, fields: { resolutiondate: '2026-12-05T00:00:00Z', assignee: { displayName: assignee }, summary: `Item ${n}`, labels: [] } });
const DONE = [done(1), done(2), done(3), done(4)];
const liveFail = {
  status: 'fail',
  confidence: 92,
  baseline: { before: { attachmentId: '31', analysedSize: { width: 800, height: 600 } }, defectBox: { x1: 1, y1: 1, x2: 9, y2: 9 } },
  verdict: {
    verdict: 'fail',
    confidence: 92,
    reasons: ['Oil still pooling.'],
    flags: [],
    after: { attachmentId: '32', analysedSize: { width: 800, height: 600 } },
    remainingDefectBox: { x1: 100, y1: 100, x2: 300, y2: 260 },
    afterRegionBox: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  m.state.clear();
  m.runs = [];
  m.items.clear();
  m.requestJira.mockImplementation(async () => jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }));
});

describe('G1 a live FAIL (issue panel, no audit) gets a Still broken tile and a thumbnail', () => {
  it('worst includes live-only fails so the tiles agree with breakdown.broken', async () => {
    m.jira.searchJql.mockImplementation(async (jql) => {
      if (jql.includes('fail, override_fail')) return [{ key: 'FAC-3' }];
      if (jql.includes('ghostlineStatus')) return [];
      return DONE;
    });
    m.state.set('FAC-3', liveFail);
    const r = await call('getFixRate', { projectKey: 'FAC', days: 90 });
    expect(r.error).toBeUndefined();
    expect(r.breakdown.broken).toBe(1);
    expect(r.worst).toHaveLength(1);
    expect(r.worst[0]).toMatchObject({ issueKey: 'FAC-3', summary: 'Item 3', assignee: 'Ana', confidence: 92, hasPhoto: true });
    expect(r.auditRun).toBeNull();

    m.photo.downloadAttachmentDecodable.mockResolvedValue({ decoded: { buffer: Buffer.from('x'), width: 800, height: 600 } });
    m.image.crop.mockResolvedValue({ buffer: Buffer.from('c'), width: 240, height: 180, offset: { x: 0, y: 0 }, scale: 1 });
    const t = await call('getWorstThumb', { projectKey: 'FAC', issueKey: 'FAC-3' });
    expect(t.error).toBeUndefined();
    expect(m.photo.downloadAttachmentDecodable.mock.calls[0][0]).toBe('32');
    expect(t.thumb).toMatchObject({ mark: 'still-visible' });
  });
});

describe('G2/G3 audit run state', () => {
  const searchNoLive = async (jql) => (jql.includes('ghostlineStatus') ? [] : DONE);

  it('a re-audit in progress keeps the last finished run\'s verdicts and reports both runs', async () => {
    m.jira.searchJql.mockImplementation(searchNoLive);
    m.runs = [
      { id: 'run-2', state: 'running', startedAt: '2026-12-16T00:00:00Z' },
      { id: 'run-1', state: 'done', startedAt: '2026-12-10T00:00:00Z', finishedAt: '2026-12-10T00:10:00Z' },
    ];
    m.items.set('run-1', [
      { issueKey: 'FAC-1', verdict: 'pass', assignee: 'Ana' },
      { issueKey: 'FAC-2', verdict: 'fail', assignee: 'Ana', confidence: 90 },
    ]);
    m.items.set('run-2', [{ issueKey: 'FAC-1', verdict: 'fail', assignee: 'Ana', confidence: 80 }]);
    const r = await call('getFixRate', { projectKey: 'FAC', days: 90 });
    // FAC-1 from the running run (newer), FAC-2 still from the finished one: nothing drops to "Not checked".
    expect(r.breakdown).toMatchObject({ broken: 2, verified: 0 });
    expect(r.verified.judged).toBe(2);
    expect(r.auditRun).toMatchObject({ id: 'run-2', state: 'running' });
    expect(r.lastCompletedAudit).toMatchObject({ id: 'run-1', finishedAt: '2026-12-10T00:10:00Z' });
  });

  it('an audit that errored with nothing finished: auditRun.state error, lastCompletedAudit null, judged 0', async () => {
    m.jira.searchJql.mockImplementation(searchNoLive);
    m.runs = [{ id: 'run-9', state: 'error', startedAt: '2026-12-16T00:00:00Z' }];
    const r = await call('getFixRate', { projectKey: 'FAC', days: 90 });
    expect(r.verified.judged).toBe(0);
    expect(r.auditRun).toMatchObject({ state: 'error' });
    expect(r.lastCompletedAudit).toBeNull();
  });
});
