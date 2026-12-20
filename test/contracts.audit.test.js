// Contract tests: audit page resolver/jobs <-> static/audit UI. Real resolver + job code, mocked Jira
// (an in-memory `ghostline` issue property) and SQL; asserts the fields the audit UI reads.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  db: new Map(),
  requestJira: vi.fn(),
  requestConfluence: vi.fn(),
  getIssue: vi.fn(),
  runVerify: vi.fn(),
  settings: { thresholds: { passMinConfidence: 85 } },
  resetAt: null,
  sql: {
    ensureSchema: vi.fn(async () => {}),
    recordReview: vi.fn(async () => {}),
    recentReviews: vi.fn(async () => []),
    calibration: vi.fn(async () => ({ threshold: 70, agreementRate: null, total: 0 })),
    computeCalibration: null,
    createAuditRun: vi.fn(),
    updateAuditRun: vi.fn(async () => ({})),
    getLatestAuditRun: vi.fn(async () => null),
    getAuditRun: vi.fn(),
    addAuditItem: vi.fn(async () => {}),
    listAuditItems: vi.fn(async () => []),
    getAuditItem: vi.fn(async () => null),
    setAuditItemReview: vi.fn(async () => {}),
    recountAuditRun: vi.fn(async () => ({})),
  },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const user = () => ({ requestJira: m.requestJira, requestConfluence: m.requestConfluence });
  const api = { asUser: user, asApp: user };
  return { default: api, route, asUser: user, asApp: user };
});
vi.mock('@forge/events', () => ({ Queue: class { push() { return { jobId: 'j' }; } } }));
vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: m.getIssue,
  getState: vi.fn(async (k) => m.db.get(k) ?? null),
  setState: vi.fn(async (k, patch) => {
    const next = { status: 'none', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [], ...(m.db.get(k) || {}), ...patch };
    m.db.set(k, next);
    return next;
  }),
  // The review queue JQL (ghostlineStatus = uncertain), answered from the property store.
  searchJql: vi.fn(async (jql) =>
    /uncertain/.test(jql) ? [...m.db.entries()].filter(([, s]) => s.status === 'uncertain').map(([key]) => ({ key, fields: { summary: `Issue ${key}`, project: { key: key.split('-')[0] } } })) : [],
  ),
  addComment: vi.fn(async () => ({ id: 'c' })),
  addLabels: vi.fn(async () => {}),
  removeLabels: vi.fn(async () => {}),
  transitionToDone: vi.fn(),
  adfText: (p) => ({ type: 'doc', version: 1, p }),
}));
vi.mock('../src/store/sql.js', async (orig) => {
  const real = await orig();
  return { ...m.sql, computeCalibration: real.computeCalibration };
});
vi.mock('../src/store/kvs.js', () => ({
  getJob: vi.fn(async () => null),
  setJob: vi.fn(async () => {}),
  updateIssuePhotoStatus: vi.fn(async () => 1),
  claimOnce: vi.fn(async () => true),
  listRecurrenceLinks: vi.fn(async () => []),
}));
vi.mock('../src/settings.js', async (orig) => ({
  ...(await orig()),
  getSettings: vi.fn(async () => m.settings),
  getCalibrationReset: vi.fn(async () => m.resetAt),
}));
vi.mock('../src/jobs/verify.js', () => ({ runVerify: m.runVerify }));
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));
vi.mock('../src/jobs/recurrenceSweep.js', () => ({ sweepRecurrences: vi.fn(async () => ({})) }));
vi.mock('../src/graph/publish.js', () => ({ publishEvidence: vi.fn(async () => null) }));
// The app's seal of its own writes (src/security/stateSeal.js): every state in m.db was written through
// the setState above, which is the app's write path, so it is sealed for what the store holds.
vi.mock('../src/security/stateSeal.js', async (orig) => {
  const real = await orig();
  return { ...real, readStateSeal: vi.fn(async (k) => (m.db.has(k) ? real.sealOf(m.db.get(k)) : null)) };
});
vi.mock('../src/pipeline/image.js', () => ({ normalize: vi.fn(), toDataUrl: vi.fn() }));

const { auditOne } = await import('../src/jobs/audit.js');
const { auditResolver } = await import('../src/resolvers/audit.js');

const call = (functionKey, payload) => auditResolver({ call: { functionKey, payload }, context: { accountId: 'acc-rev' } }, { principal: { accountId: 'acc-rev' } });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const issue = (key, extra = {}) => ({
  key,
  fields: {
    summary: `Issue ${key}`,
    reporter: { accountId: 'rep' },
    assignee: null,
    created: '2026-10-01T10:00:00.000Z',
    attachment: [
      { id: '11', filename: 'before.jpg', mimeType: 'image/jpeg', size: 1, created: '2026-10-01T10:02:00.000Z', author: { accountId: 'rep' } },
      { id: '12', filename: 'after.jpg', mimeType: 'image/jpeg', size: 1, created: '2026-10-05T10:00:00.000Z', author: { accountId: 'tech' } },
    ],
    project: { key: key.split('-')[0] },
    status: { statusCategory: { key: 'done' } },
    labels: [],
    ...extra,
  },
});
const uncertain = { verdict: 'uncertain', confidence: 55, samePlace: 'yes', defectResolved: 'uncertain', claimSupported: 'uncertain', reasons: ['Shadowed'], flags: [], after: { attachmentId: '12' } };
const baseline = { before: { attachmentId: '11' }, defectLabel: 'stain', defectBox: { x1: 1, y1: 1, x2: 5, y2: 5 } };

beforeEach(() => {
  vi.clearAllMocks();
  m.db.clear();
  m.resetAt = null;
  m.settings = { thresholds: { passMinConfidence: 85 } };
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });
    }
    if (r.value.startsWith('/rest/api/3/search')) return jsonRes({ issues: [] });
    return jsonRes({}, 404);
  });
});

describe('F2 an uncertain audit item reaches the review queue and can be decided', () => {
  it('auditOne queues it (issue property), listReviewQueue lists it, submitReview marks the audit row reviewed', async () => {
    m.getIssue.mockResolvedValue(issue('GHST-10'));
    m.runVerify.mockResolvedValue({ ok: true, mode: 'audit', verdict: uncertain, baseline });
    const row = await auditOne('run-1', 'GHST-10');
    expect(row.verdict).toBe('uncertain');
    expect(m.db.get('GHST-10')).toMatchObject({ status: 'uncertain', verdict: { verdict: 'uncertain' }, baseline: { before: { attachmentId: '11' } } });

    const queue = await call('listReviewQueue', { projectKey: 'GHST' });
    expect(queue.error).toBeUndefined();
    const rows = Array.isArray(queue) ? queue : queue.items ?? queue.queue ?? queue;
    expect(JSON.stringify(rows)).toContain('GHST-10');

    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1', state: 'done' });
    m.sql.getAuditItem.mockResolvedValue({ issueKey: 'GHST-10', verdict: 'uncertain', reasons: ['Shadowed'] });
    const res = await call('submitReview', { issueKey: 'GHST-10', decision: 'approve', note: 'Dry on site' });
    expect(res.error).toBeUndefined();
    expect(m.db.get('GHST-10').status).toBe('override_pass');
    expect(m.sql.setAuditItemReview).toHaveBeenCalledWith('run-1', 'GHST-10', 'override_pass', ['Reviewer approved this fix: "Dry on site"', 'Shadowed']);
    expect(m.sql.recountAuditRun).toHaveBeenCalledWith('run-1');
  });

  it('never overwrites a live verdict or a reviewer decision', async () => {
    m.db.set('GHST-11', { status: 'pass', verdict: { verdict: 'pass' } });
    m.getIssue.mockResolvedValue(issue('GHST-11'));
    m.runVerify.mockResolvedValue({ ok: true, mode: 'audit', verdict: uncertain, baseline });
    await auditOne('run-1', 'GHST-11');
    expect(m.db.get('GHST-11').status).toBe('pass');
  });
});

describe('F5 "Closed by" for sample work items', () => {
  it('the contractor label names who closed it (the assignee chart and Closed-by filter read item.assignee)', async () => {
    m.getIssue.mockResolvedValue(issue('GHST-5', { labels: ['ghostline-sample', 'ghostline-sample-history-05', 'ghostline-contractor-northside-hvac'] }));
    m.runVerify.mockResolvedValue({ ok: true, mode: 'audit', verdict: { ...uncertain, verdict: 'fail', confidence: 90 }, baseline });
    expect((await auditOne('run-1', 'GHST-5')).assignee).toBe('Northside HVAC Ltd');
    m.getIssue.mockResolvedValue(issue('FAC-5', { assignee: { displayName: 'Ann' } }));
    expect((await auditOne('run-1', 'FAC-5')).assignee).toBe('Ann');
  });
});

describe('F1 Confluence capability', () => {
  it('getConfluenceStatus is enabled:false when Forge cannot reach Confluence (Jira-only install)', async () => {
    m.requestConfluence.mockRejectedValue(new Error('missing scope'));
    expect(await call('getConfluenceStatus', {})).toMatchObject({ enabled: false });
    m.requestConfluence.mockResolvedValue({ ok: false, status: 403, json: async () => ({}) });
    expect(await call('getConfluenceStatus', {})).toMatchObject({ enabled: false });
    m.requestConfluence.mockResolvedValue({ ok: true, status: 200, json: async () => ({ results: [] }) });
    expect(await call('getConfluenceStatus', {})).toEqual({ enabled: true });
  });
});

describe('F4 getCalibration carries the admin minimum and honours a reset', () => {
  it('returns passMinConfidence / calibrated / resetAt and lists only decisions after the reset', async () => {
    m.resetAt = '2026-12-10T00:00:00.000Z';
    m.sql.recentReviews.mockResolvedValue([
      { issueKey: 'FAC-2', decision: 'approve', modelVerdict: 'pass', modelConfidence: 80, at: '2026-12-12T00:00:00.000Z' },
      { issueKey: 'FAC-1', decision: 'reject', modelVerdict: 'pass', modelConfidence: 80, at: '2026-12-01T00:00:00.000Z' },
    ]);
    const res = await call('getCalibration', { projectKey: 'FAC' });
    expect(res).toMatchObject({ passMinConfidence: 85, calibrated: false, resetAt: '2026-12-10T00:00:00.000Z', total: 1, threshold: 85 });
    expect(res.recent.map((d) => d.issueKey)).toEqual(['FAC-2']);
  });
});
