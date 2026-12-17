import { describe, it, expect, vi, beforeEach } from 'vitest';

// getAuditReport adds each item's Jira resolution date (resolvedAt) so the audit wall can say "Done 41 days ago".
const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(),
    searchJql: vi.fn(),
    addComment: vi.fn(),
    addLabels: vi.fn(),
    removeLabels: vi.fn(),
    adfText: (p) => p,
  },
  sql: {
    ensureSchema: vi.fn(async () => {}),
    recordReview: vi.fn(),
    recentReviews: vi.fn(async () => []),
    calibration: vi.fn(),
    getLatestAuditRun: vi.fn(async () => null),
    getAuditRun: vi.fn(),
    listAuditItems: vi.fn(async () => []),
    getAuditItem: vi.fn(),
  },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/store/sql.js', () => m.sql);
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn(), setJob: vi.fn(), updateIssuePhotoStatus: vi.fn(), listRecurrenceLinks: vi.fn(async () => []) }));
vi.mock('../src/jobs/verify.js', () => ({ runVerify: vi.fn() }));
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));
vi.mock('../src/pipeline/image.js', () => ({ normalize: vi.fn(), toDataUrl: vi.fn() }));

const { auditResolver } = await import('../src/resolvers/audit.js');
const call = (functionKey, payload) => auditResolver({ call: { functionKey, payload }, context: {} }, { principal: { accountId: 'acc' } });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const item = (o) => ({ issueKey: 'FAC-1', summary: 's', assignee: 'Ann', verdict: 'fail', confidence: 80, flags: '[]', reasons: '[]', recurrenceOf: null, ...o });

beforeEach(() => {
  vi.clearAllMocks();
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });
    }
    return jsonRes({}, 404);
  });
});

describe('getAuditReport closed dates', () => {
  it('adds resolvedAt from one JQL over the run window, widened by the run age', async () => {
    const startedAt = new Date(Date.now() - 3 * 86400000 + 3600000).toISOString();
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-dates-1', projectKey: 'FAC', state: 'done', days: 30, startedAt });
    m.sql.listAuditItems.mockResolvedValue([item({ issueKey: 'FAC-1' }), item({ issueKey: 'FAC-2', verdict: 'pass' })]);
    m.jira.searchJql.mockResolvedValue([{ key: 'FAC-1', fields: { resolutiondate: '2026-11-06T09:14:00.000+0000' } }]);
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res.items.map((i) => [i.issueKey, i.resolvedAt])).toEqual([
      ['FAC-1', '2026-11-06T09:14:00.000+0000'],
      ['FAC-2', null],
    ]);
    expect(m.jira.searchJql).toHaveBeenCalledWith('project = "FAC" AND resolved >= -34d ORDER BY resolved DESC', ['resolutiondate'], 1000);

    // A finished run's dates are cached: the 3s poll does not search Jira again.
    await call('getAuditReport', { projectKey: 'FAC' });
    expect(m.jira.searchJql).toHaveBeenCalledTimes(1);
  });

  it('a failing search still returns the report, without dates', async () => {
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-dates-2', projectKey: 'FAC', state: 'done', days: 30 });
    m.sql.listAuditItems.mockResolvedValue([item({ issueKey: 'FAC-3' })]);
    m.jira.searchJql.mockRejectedValue(new Error('JQL search failed: 400'));
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res.error).toBeUndefined();
    expect(res.items[0]).toMatchObject({ issueKey: 'FAC-3', resolvedAt: null });
  });

  it('does not search when the run has no items', async () => {
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-dates-3', projectKey: 'FAC', state: 'running', days: 30 });
    m.sql.listAuditItems.mockResolvedValue([]);
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res.items).toEqual([]);
    expect(m.jira.searchJql).not.toHaveBeenCalled();
  });
});
