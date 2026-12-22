import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  earlierSeal: vi.fn(async () => ({ seal: null, unread: false })),
  push: vi.fn(async () => ({ jobId: 'job-1' })),
  jira: {
    getIssue: vi.fn(),
    getState: vi.fn(),
    setState: vi.fn(async (k, p) => p),
    searchJql: vi.fn(),
    addComment: vi.fn(async () => ({ id: 'c1' })),
    addLabels: vi.fn(async () => {}),
    removeLabels: vi.fn(async () => {}),
    transitionToDone: vi.fn(),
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
  kvs: {
    getJob: vi.fn(),
    setJob: vi.fn(async () => {}),
    updateIssuePhotoStatus: vi.fn(async () => 1),
    claimOnce: vi.fn(async () => true),
    listRecurrenceLinks: vi.fn(async () => []),
  },
  verify: { runVerify: vi.fn() },
  recurrence: { findRecurrenceCandidates: vi.fn(async () => []) },
  sweep: { sweepRecurrences: vi.fn(async ({ projectKey }) => ({ projectKey, checked: 0, linked: [] })) },
  // The Done gate is in force unless a test says otherwise (src/pipeline/gateStatus.js, src/settings.js).
  gate: { gateOn: vi.fn(async () => true) },
  settings: { getSettings: vi.fn(async () => null) },
  // App-only seals (src/security/stateSeal.js), keyed like KVS: seal:<KEY>. A key with no entry is
  // sealed for whatever getState returns (the app wrote it); tests seed a mismatch or null to forge.
  seals: new Map(),
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
// Real enqueue.js on top of a fake Queue, so the batching test exercises the real split.
vi.mock('@forge/events', () => ({
  Queue: class {
    constructor({ key }) {
      this.key = key;
    }
    push(events) {
      return m.push(this.key, events);
    }
  },
}));
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/store/sql.js', () => m.sql);
vi.mock('../src/store/kvs.js', () => m.kvs);
vi.mock('../src/jobs/verify.js', () => m.verify);
vi.mock('../src/pipeline/recurrence.js', () => m.recurrence);
vi.mock('../src/jobs/recurrenceSweep.js', () => m.sweep);
vi.mock('../src/pipeline/image.js', () => ({ normalize: vi.fn(), toDataUrl: vi.fn() }));
vi.mock('../src/pipeline/gateStatus.js', () => m.gate);
vi.mock('../src/settings.js', async (importOriginal) => ({ ...(await importOriginal()), getSettings: m.settings.getSettings }));
// The seal of a work item under a key it had before it was moved to another project (#357): none, unless a test says so.
vi.mock('../src/validator/doneGate.js', async (importOriginal) => ({ ...(await importOriginal()), sealUnderPreviousKeys: m.earlierSeal }));
vi.mock('../src/security/stateSeal.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    readStateSeal: vi.fn(async (issueKey) => {
      const k = `seal:${String(issueKey).toUpperCase()}`;
      return m.seals.has(k) ? m.seals.get(k) : real.sealOf(await m.jira.getState(issueKey));
    }),
  };
});

const auditJobs = await import('../src/jobs/audit.js');
const { startAudit, auditJob, auditJql, deriveProgress } = auditJobs;
const { auditResolver, summarizeAudit, reusedClusters, visibleRun } = await import('../src/resolvers/audit.js');

const call = (functionKey, payload) =>
  auditResolver({ call: { functionKey, payload }, context: {} }, { principal: { accountId: 'acc-rev' } });
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

const att = (id, filename, created, author) => ({
  id,
  filename,
  mimeType: 'image/jpeg',
  size: 1,
  created,
  author: { accountId: author },
});
const doneIssue = (n, withAfter = true) => ({
  key: `FAC-${n}`,
  fields: {
    summary: `Issue ${n}`,
    reporter: { accountId: 'rep' },
    assignee: { displayName: 'Tech' },
    created: '2026-10-01T10:00:00.000Z',
    attachment: [
      att(`${n}01`, 'before.jpg', '2026-10-01T10:02:00.000Z', 'rep'),
      ...(withAfter ? [att(`${n}02`, 'after.jpg', '2026-10-05T10:00:00.000Z', 'tech')] : []),
    ],
  },
});

const item = (o) => ({ issueKey: 'FAC-1', summary: 's', assignee: 'Ann', verdict: 'pass', confidence: 80, flags: [], reasons: [], recurrenceOf: null, ...o });

beforeEach(() => {
  vi.clearAllMocks();
  m.seals.clear();
  m.earlierSeal.mockResolvedValue({ seal: null, unread: false });
  m.gate.gateOn.mockResolvedValue(true);
  m.settings.getSettings.mockResolvedValue(null);
  m.kvs.claimOnce.mockResolvedValue(true);
  m.kvs.listRecurrenceLinks.mockResolvedValue([]);
  m.sql.getLatestAuditRun.mockResolvedValue(null);
  m.sql.listAuditItems.mockResolvedValue([]);
  m.recurrence.findRecurrenceCandidates.mockResolvedValue([]);
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) });
    }
    return jsonRes({}, 404);
  });
});

describe('audit report aggregation', () => {
  it('computes still-broken rate, upper bound and skips unjudged items', () => {
    const items = [
      item({ issueKey: 'FAC-1', verdict: 'fail', assignee: 'Ann', confidence: 91 }),
      item({ issueKey: 'FAC-2', verdict: 'fail', assignee: 'Bob', confidence: 70 }),
      item({ issueKey: 'FAC-3', verdict: 'pass', assignee: 'Ann' }),
      item({ issueKey: 'FAC-4', verdict: 'pass', assignee: 'Ann' }),
      item({ issueKey: 'FAC-5', verdict: 'uncertain', assignee: 'Bob' }),
      item({ issueKey: 'FAC-6', verdict: 'skipped', assignee: 'Cy' }),
    ];
    const s = summarizeAudit(items);
    expect(s.counts).toEqual({ pass: 2, fail: 2, uncertain: 1, skipped: 1 });
    expect(s.judged).toBe(5);
    expect(s.stillBrokenRate).toBe(0.4);
    expect(s.stillBrokenUpperBound).toBe(0.6);
    // Equal fail counts: the higher fail rate ranks first.
    expect(s.byAssignee.map((a) => [a.name, a.total, a.fail, a.failRate])).toEqual([
      ['Bob', 2, 1, 0.5],
      ['Ann', 3, 1, 0.3333],
    ]);
    expect(s.worst[0].issueKey).toBe('FAC-1');
  });

  it('dedupes retried rows and handles an empty run', () => {
    expect(summarizeAudit([]).stillBrokenRate).toBe(0);
    const s = summarizeAudit([item({ verdict: 'uncertain' }), item({ verdict: 'fail' })]);
    expect(s.counts.fail).toBe(1);
    expect(s.counts.uncertain).toBe(0);
  });

  it('clusters reused after photos transitively from flag details (JSON or objects)', () => {
    const reused = (key, other) => ({ code: 'after_reused_from_other_issue', hard: true, detail: `matches photo on ${other}` });
    const items = [
      item({ issueKey: 'FAC-10', verdict: 'fail', flags: [reused('FAC-10', 'FAC-3')] }),
      item({ issueKey: 'FAC-12', verdict: 'fail', flags: JSON.stringify([reused('FAC-12', 'FAC-10')]) }),
      item({ issueKey: 'FAC-20', verdict: 'fail', flags: [reused('FAC-20', 'FAC-21')] }),
      item({ issueKey: 'FAC-30', verdict: 'fail', flags: [{ code: 'no_exif', hard: false, detail: 'FAC-31' }] }),
    ];
    expect(reusedClusters(items)).toEqual([
      ['FAC-3', 'FAC-10', 'FAC-12'],
      ['FAC-20', 'FAC-21'],
    ]);
    const s = summarizeAudit(items);
    expect(s.reusedPhotos).toBe(3);
    expect(s.flagCounts.no_exif).toBe(1);
  });

  it('does not call a merely similar photo the same photo: clusters go by the flag sources, or the first sentence', () => {
    const detail = 'The after photo is already attached to FAC-2. It also looks like photos on FAC-9.';
    const reused = (extra = {}) => ({ code: 'after_reused_from_other_issue', hard: true, detail, ...extra });
    // Older rows: no sources list, only the "already attached to" key counts.
    expect(reusedClusters([item({ issueKey: 'FAC-14', verdict: 'fail', flags: [reused()] })])).toEqual([['FAC-2', 'FAC-14']]);
    // Newer rows: every near-identical source counts, a similar photo does not.
    expect(reusedClusters([item({ issueKey: 'FAC-14', verdict: 'fail', flags: [reused({ sources: ['FAC-2', 'FAC-5'] })] })])).toEqual([
      ['FAC-2', 'FAC-5', 'FAC-14'],
    ]);
  });

  it('lists recurrences from string, array and object forms', () => {
    const s = summarizeAudit([
      item({ issueKey: 'FAC-1', recurrenceOf: 'FAC-0' }),
      item({ issueKey: 'FAC-2', recurrenceOf: [{ issueKey: 'FAC-9', distance: 4 }] }),
      item({ issueKey: 'FAC-3', recurrenceOf: '["FAC-8"]' }),
      item({ issueKey: 'FAC-4', recurrenceOf: null }),
    ]);
    expect(s.recurrences).toEqual([
      { issueKey: 'FAC-1', of: 'FAC-0' },
      { issueKey: 'FAC-2', of: 'FAC-9' },
      { issueKey: 'FAC-3', of: 'FAC-8' },
    ]);
  });

  it('derives run progress and completion from item rows', () => {
    const p = deriveProgress([item({ verdict: 'fail', flags: [{ code: 'after_reused_from_other_issue' }] }), item({ issueKey: 'FAC-2', recurrenceOf: 'FAC-0' })], 2);
    expect(p).toMatchObject({ processed: 2, state: 'done', reusedPhotos: 1, recurrences: 1, counts: { pass: 1, fail: 1, uncertain: 0, skipped: 0 } });
    expect(deriveProgress([item({})], 3).state).toBe('running');
  });
});

describe('startAudit', () => {
  it('builds the spec JQL and rejects injection', () => {
    expect(auditJql('fac', 90)).toBe('project = "FAC" AND statusCategory = done AND resolved >= -90d AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck")) ORDER BY resolved DESC');
    expect(() => auditJql('FAC" OR 1=1', 90)).toThrow();
  });

  it('filters to issues with a before+after pair and enqueues one event per key under a run concurrency limit', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-1', projectKey: 'FAC', days: 180, state: 'queued', total: 0, eligible: 0 });
    const issues = [...Array.from({ length: 23 }, (_, i) => doneIssue(i + 1)), doneIssue(90, false), doneIssue(91, false)];
    m.jira.searchJql.mockResolvedValue(issues);
    const run = await startAudit({ projectKey: 'FAC', days: 180 });

    expect(m.jira.searchJql).toHaveBeenCalledWith(
      'project = "FAC" AND statusCategory = done AND resolved >= -180d AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck")) ORDER BY resolved DESC',
      ['attachment', 'reporter', 'created', 'summary', 'assignee', 'labels'],
      1000,
    );
    expect(run).toMatchObject({ id: 'run-1', total: 25, eligible: 23, state: 'running', batches: 23 });
    expect(m.sql.updateAuditRun).toHaveBeenCalledWith('run-1', { total: 25, eligible: 23, state: 'running' });
    expect(m.push).toHaveBeenCalledTimes(1);
    const [queueKey, events] = m.push.mock.calls[0];
    expect(queueKey).toBe('ghostline-audit');
    expect(events.map((e) => e.body.issueKeys.length)).toEqual(Array(23).fill(1));
    expect(events.every((e) => e.body.auditRunId === 'run-1')).toBe(true);
    expect(events.every((e) => e.concurrency?.key === 'audit-run-1' && e.concurrency.limit >= 1 && e.concurrency.limit <= 5)).toBe(true);
    expect(events.flatMap((e) => e.body.issueKeys)).not.toContain('FAC-90');
  });

  it('#80: 400 eligible work items enqueue at most maxAuditItems (default 150), the most recent after photos', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-400', projectKey: 'FAC', days: 3650, state: 'queued', total: 0, eligible: 0 });
    const at = (n) => new Date(Date.UTC(2026, 0, 1) + n * 3600e3).toISOString();
    const issues = Array.from({ length: 400 }, (_, i) => ({
      key: `FAC-${i + 1}`,
      fields: {
        summary: `Issue ${i + 1}`,
        reporter: { accountId: 'rep' },
        created: '2025-12-01T10:00:00.000Z',
        attachment: [att(`b${i}`, 'before.jpg', '2025-12-01T10:02:00.000Z', 'rep'), att(`a${i}`, 'after.jpg', at(i), 'tech')],
      },
    }));
    m.jira.searchJql.mockResolvedValue(issues.reverse()); // the JQL returns newest-resolved first
    const run = await startAudit({ projectKey: 'FAC', days: 3650 });
    expect(run).toMatchObject({ total: 400, eligible: 150, truncatedFrom: 400, state: 'running' });
    expect(m.sql.updateAuditRun).toHaveBeenCalledWith('run-400', { total: 400, eligible: 150, state: 'running' });
    const keys = m.push.mock.calls.flatMap(([, events]) => events.flatMap((e) => e.body.issueKeys));
    expect(keys).toHaveLength(150);
    expect(new Set(keys)).toEqual(new Set(Array.from({ length: 150 }, (_, i) => `FAC-${251 + i}`)));
  });

  it('#503: a scan that hits the 1,000 search limit says so on the run, one below it does not', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-big', projectKey: 'FAC', days: 365, state: 'queued', total: 0, eligible: 0 });
    const issues = (n) => Array.from({ length: n }, (_, i) => doneIssue(i + 1, i < 10));
    m.jira.searchJql.mockResolvedValue(issues(1000));
    expect(await startAudit({ projectKey: 'FAC', days: 365 })).toMatchObject({ total: 1000, eligible: 10, scanLimit: 1000 });
    m.jira.searchJql.mockResolvedValue(issues(999));
    expect(await startAudit({ projectKey: 'FAC', days: 365 })).not.toHaveProperty('scanLimit');
  });

  it('#503: visibleRun drops the search limit when some work items are hidden from the caller', () => {
    const run = { id: 'r', total: 1000, eligible: 3, scanLimit: 1000, truncatedFrom: 9 };
    expect(visibleRun(run, [], 0)).toEqual(run);
    const seen = visibleRun(run, [], 1);
    expect(seen).not.toHaveProperty('scanLimit');
    expect(seen).not.toHaveProperty('truncatedFrom');
  });

  it('#80: capEligible keeps the tail (most recent) and reports the cut', () => {
    expect(auditJobs.capEligible(['a', 'b', 'c'], 2)).toEqual({ keys: ['b', 'c'], truncatedFrom: 3 });
    expect(auditJobs.capEligible(['a', 'b'], 2)).toEqual({ keys: ['a', 'b'], truncatedFrom: null });
    expect(auditJobs.maxAuditItemsFrom({ thresholds: { maxAuditItems: 25 } })).toBe(25);
    expect(auditJobs.maxAuditItemsFrom({ thresholds: { maxAuditItems: 'x' } })).toBe(150);
    expect(auditJobs.maxAuditItemsFrom(null)).toBe(150);
  });

  it('marks the run done immediately when nothing is eligible', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-2', projectKey: 'FAC', days: 30, state: 'queued' });
    m.jira.searchJql.mockResolvedValue([doneIssue(1, false)]);
    const run = await startAudit({ projectKey: 'FAC', days: 30 });
    expect(run).toMatchObject({ state: 'done', total: 1, eligible: 0 });
    expect(m.push).not.toHaveBeenCalled();
  });

  it('reuses a fresh in-flight run instead of starting a parallel one', async () => {
    const live = { id: 'run-0', state: 'running', days: 180, eligible: 4, startedAt: new Date().toISOString() };
    m.sql.getLatestAuditRun.mockResolvedValue(live);
    expect(await startAudit({ projectKey: 'FAC' })).toBe(live);
    expect(m.sql.createAuditRun).not.toHaveBeenCalled();
  });

  it('does not reuse a stale queued run (a start that died) and starts a new one', async () => {
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-old', state: 'queued', days: 180, eligible: 0, startedAt: new Date(Date.now() - 10 * 60e3).toISOString() });
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-new', projectKey: 'FAC', days: 180, state: 'queued' });
    m.jira.searchJql.mockResolvedValue([doneIssue(1)]);
    expect(await startAudit({ projectKey: 'FAC' })).toMatchObject({ id: 'run-new', state: 'running' });
  });

  it('hands a scan that does not fit in the resolver budget to the audit consumer', async () => {
    vi.useFakeTimers();
    try {
      m.sql.createAuditRun.mockResolvedValue({ id: 'run-9', projectKey: 'FAC', days: 180, state: 'queued' });
      m.jira.searchJql.mockReturnValue(new Promise(() => {})); // never finishes in time
      const p = startAudit({ projectKey: 'FAC' });
      await vi.advanceTimersByTimeAsync(auditJobs.START_SCAN_BUDGET_MS + 10);
      expect(await p).toMatchObject({ id: 'run-9', state: 'queued' });
      expect(m.push).toHaveBeenCalledWith('ghostline-audit', { body: { auditRunId: 'run-9', scan: { projectKey: 'FAC', days: 180 } } });
    } finally {
      vi.useRealTimers();
    }
    // The consumer runs the scan and enqueues the work items.
    m.push.mockClear();
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-9', projectKey: 'FAC', days: 180, state: 'queued' });
    m.jira.searchJql.mockResolvedValue([doneIssue(1), doneIssue(2)]);
    const res = await auditJob({ body: { auditRunId: 'run-9', scan: { projectKey: 'FAC', days: 180 } } });
    expect(res).toMatchObject({ scanned: true, run: { state: 'running', eligible: 2 } });
    expect(m.push.mock.calls[0][1].map((e) => e.body.issueKeys)).toEqual([['FAC-1'], ['FAC-2']]);
    // A redelivered scan event does nothing.
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-9', state: 'running' });
    expect((await auditJob({ body: { auditRunId: 'run-9', scan: { projectKey: 'FAC', days: 180 } } })).scanned).toBe(false);
  });

  it('records an error state when the search fails', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-3', projectKey: 'FAC', days: 180 });
    m.jira.searchJql.mockRejectedValue(new Error('JQL search failed (400)'));
    await expect(startAudit({ projectKey: 'FAC' })).rejects.toThrow(/JQL/);
    expect(m.sql.updateAuditRun).toHaveBeenCalledWith('run-3', expect.objectContaining({ state: 'error' }));
  });
});

describe('auditJob', () => {
  it('verifies each key in audit mode, records items and marks the run done', async () => {
    m.jira.getIssue.mockImplementation(async (key) => ({ ...doneIssue(Number(key.split('-')[1])), key }));
    m.verify.runVerify.mockImplementation(async ({ issueKey }) =>
      issueKey === 'FAC-2'
        ? { ok: false, error: 'No AFTER photo found on this work item' }
        : {
            ok: true,
            verdict: {
              verdict: issueKey === 'FAC-1' ? 'fail' : 'pass',
              confidence: 88,
              flags: [],
              reasons: ['r'],
              after: { attachmentId: `${issueKey}-after` },
            },
            baseline: { before: { dhash: 'abcd' } },
            recurrenceOf: issueKey === 'FAC-3' ? [{ issueKey: 'FAC-0', distance: 5 }] : [],
          },
    );
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 3 });

    const res = await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1', 'FAC-2', 'FAC-3'] } });

    expect(m.verify.runVerify).toHaveBeenCalledWith({ issueKey: 'FAC-1', mode: 'audit', auditRunId: 'run-1' });
    expect(rows.map((r) => [r.issueKey, r.verdict])).toEqual([
      ['FAC-1', 'fail'],
      ['FAC-2', 'skipped'],
      ['FAC-3', 'pass'],
    ]);
    expect(rows[0]).toMatchObject({ runId: 'run-1', summary: 'Issue 1', assignee: 'Tech', beforeId: '101', afterId: 'FAC-1-after' });
    expect(rows[2].recurrenceOf).toBe('FAC-0');
    expect(res.run).toMatchObject({ processed: 3, state: 'done', counts: { pass: 1, fail: 1, uncertain: 0, skipped: 1 }, recurrences: 1 });
    expect(m.sql.updateAuditRun).toHaveBeenCalledWith('run-1', expect.objectContaining({ state: 'done', processed: 3 }));
    // Audit mode never posts comments or labels.
    expect(m.jira.addComment).not.toHaveBeenCalled();
    expect(m.jira.addLabels).not.toHaveBeenCalled();
  });

  it('sweeps the project for recurrences once when the run finishes (not while it is running)', async () => {
    m.jira.getIssue.mockImplementation(async (key) => ({ ...doneIssue(Number(key.split('-')[1])), key }));
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: { verdict: 'pass', confidence: 90, flags: [], reasons: [] }, recurrenceOf: [] });
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-7', projectKey: 'FAC', eligible: 2 });
    m.sweep.sweepRecurrences.mockResolvedValueOnce({ projectKey: 'FAC', checked: 1, linked: [{ issueKey: 'FAC-9', of: 'FAC-1', distance: 3, method: 'hash' }] });

    const first = await auditJob({ body: { auditRunId: 'run-7', issueKeys: ['FAC-1'] } });
    expect(first.run.state).toBe('running');
    expect(m.sweep.sweepRecurrences).not.toHaveBeenCalled();

    const last = await auditJob({ body: { auditRunId: 'run-7', issueKeys: ['FAC-2'] } });
    expect(last.run.state).toBe('done');
    expect(m.kvs.claimOnce).toHaveBeenCalledWith('recsweep:run-7');
    expect(m.sweep.sweepRecurrences).toHaveBeenCalledTimes(1);
    expect(m.sweep.sweepRecurrences).toHaveBeenCalledWith(expect.objectContaining({ projectKey: 'FAC', deadline: expect.any(Number) }));
    expect(last.recurrenceSweep.linked).toEqual([expect.objectContaining({ issueKey: 'FAC-9', of: 'FAC-1' })]);

    // A redelivered final event finds the sweep already claimed.
    m.kvs.claimOnce.mockResolvedValueOnce(false);
    const again = await auditJob({ body: { auditRunId: 'run-7', issueKeys: ['FAC-2'] } });
    expect(again.recurrenceSweep).toBeUndefined();
    expect(m.sweep.sweepRecurrences).toHaveBeenCalledTimes(1);

    // A failing sweep never fails the audit job.
    m.sweep.sweepRecurrences.mockRejectedValueOnce(new Error('boom'));
    const failed = await auditJob({ body: { auditRunId: 'run-8', issueKeys: ['FAC-1', 'FAC-2'] } });
    expect(failed.error).toBeUndefined();
  });

  it('a truncated recurrence sweep continues in a follow-up audit event with the work items it did not finish', async () => {
    m.jira.getIssue.mockImplementation(async (key) => ({ ...doneIssue(Number(key.split('-')[1])), key }));
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: { verdict: 'pass', confidence: 90, flags: [], reasons: [] }, recurrenceOf: [] });
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-9', projectKey: 'FAC', eligible: 1 });
    m.sweep.sweepRecurrences.mockResolvedValueOnce({ projectKey: 'FAC', checked: 2, linked: [], truncated: true, remaining: ['FAC-30', 'FAC-29'] });
    m.push.mockClear();
    await auditJob({ body: { auditRunId: 'run-9', issueKeys: ['FAC-1'] } });
    expect(m.push).toHaveBeenCalledTimes(1);
    const [queueKey, event] = m.push.mock.calls[0];
    expect(queueKey).toBe('ghostline-audit');
    expect(event).toEqual({ body: { auditRunId: 'run-9', sweep: { onlyIssueKeys: ['FAC-30', 'FAC-29'], round: 1 } } });

    // The follow-up event sweeps only those work items (no second claim needed).
    m.kvs.claimOnce.mockClear();
    m.sweep.sweepRecurrences.mockResolvedValueOnce({ projectKey: 'FAC', checked: 2, linked: [] });
    const res = await auditJob(event);
    expect(m.kvs.claimOnce).not.toHaveBeenCalled();
    expect(m.sweep.sweepRecurrences).toHaveBeenLastCalledWith(expect.objectContaining({ projectKey: 'FAC', onlyIssueKeys: ['FAC-30', 'FAC-29'] }));
    expect(res.recurrenceSweep).toMatchObject({ checked: 2 });
    expect(m.push).toHaveBeenCalledTimes(1);
  });

  it('keeps the run running while other batches are outstanding', async () => {
    m.jira.getIssue.mockResolvedValue(doneIssue(1));
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: { verdict: 'uncertain', confidence: 40, flags: [], reasons: [] } });
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 23 });
    const res = await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1'] } });
    expect(res.run.state).toBe('running');
  });

  it('hash-only fallback: the shared Done/resolved-before rule runs in findRecurrenceCandidates; a same-picture match is not a recurrence', async () => {
    m.jira.getIssue.mockImplementation(async (key, fields) =>
      key === 'FAC-1'
        ? { ...doneIssue(1), key }
        : { key, fields: { resolutiondate: key === 'FAC-OLD-1' ? '2026-01-01T00:00:00Z' : '2026-11-30T00:00:00Z' } },
    );
    // No recurrence field from verify at all -> hash-only fallback, capped at the "reused" distance.
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: { verdict: 'pass', confidence: 90 }, baseline: { before: { dhash: 'ff' } } });
    m.recurrence.findRecurrenceCandidates.mockResolvedValue([
      { issueKey: 'FAC-50', distance: 3 },
      { issueKey: 'FAC-OLD-1', distance: 6 },
    ]);
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 1 });
    await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1'] } });
    // FAC-50 (distance 3) is the same picture as this BEFORE photo: a recycled photo, skipped.
    expect(rows[0].recurrenceOf).toBe('FAC-OLD-1');
    expect(m.recurrence.findRecurrenceCandidates).toHaveBeenCalledWith(expect.objectContaining({ maxDistance: 8, reportedAt: doneIssue(1).fields.created }));
  });

  it('trusts verify\'s (model-confirmed) empty recurrence list instead of a loose hash lookup', async () => {
    m.jira.getIssue.mockImplementation(async (key) => ({ ...doneIssue(1), key }));
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: { verdict: 'pass', confidence: 90 }, baseline: { before: { dhash: 'ff' } }, recurrenceOf: [] });
    m.recurrence.findRecurrenceCandidates.mockClear();
    m.recurrence.findRecurrenceCandidates.mockResolvedValue([{ issueKey: 'FAC-50', distance: 3 }]);
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 1 });
    await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1'] } });
    expect(rows[0].recurrenceOf).toBeNull();
    expect(m.recurrence.findRecurrenceCandidates).not.toHaveBeenCalled();
  });

  it('records the reviewer decision, not a fresh model answer, for a reviewed item', async () => {
    m.jira.getIssue.mockResolvedValue({ ...doneIssue(1), key: 'FAC-1' });
    m.verify.runVerify.mockResolvedValue({
      ok: true,
      verdict: { verdict: 'uncertain', confidence: 55, flags: [], reasons: ['blurry'] },
      state: { status: 'override_pass', review: { note: 'Checked on site' } },
    });
    const rows = [];
    m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
    m.sql.listAuditItems.mockImplementation(async () => rows);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 1 });
    await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1'] } });
    expect(rows[0].verdict).toBe('override_pass');
    expect(rows[0].reasons[0]).toMatch(/Reviewer approved this fix: "Checked on site"/);
  });

  it('skips keys already recorded for the run (redelivered event)', async () => {
    m.sql.listAuditItems.mockResolvedValue([{ runId: 'run-1', issueKey: 'FAC-1', verdict: 'pass' }]);
    m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 1 });
    const res = await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1'] } });
    expect(res.processed).toBe(0);
    expect(m.verify.runVerify).not.toHaveBeenCalled();
    expect(res.run.state).toBe('done');
  });

  it('re-queues the keys it has no time left for instead of being killed mid-batch', async () => {
    let now = Date.parse('2026-12-17T12:00:00Z');
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      m.jira.getIssue.mockImplementation(async (key) => ({ ...doneIssue(Number(key.split('-')[1])), key }));
      m.verify.runVerify.mockImplementation(async () => {
        now += 300 * 1000; // each verification takes 5 minutes
        return { ok: true, verdict: { verdict: 'pass', confidence: 90, flags: [], reasons: [] } };
      });
      const rows = [];
      m.sql.addAuditItem.mockImplementation(async (r) => rows.push(r));
      m.sql.listAuditItems.mockImplementation(async () => rows);
      m.sql.getAuditRun.mockResolvedValue({ id: 'run-1', eligible: 3 });
      const res = await auditJob({ body: { auditRunId: 'run-1', issueKeys: ['FAC-1', 'FAC-2', 'FAC-3'] } });
      expect(res.processed).toBe(1);
      expect(res.deferred).toBe(2);
      const requeued = m.push.mock.calls.flatMap(([, events]) => events.map((e) => e.body.issueKeys)).flat();
      expect(requeued).toEqual(['FAC-2', 'FAC-3']);
      expect(res.run.state).toBe('running');
    } finally {
      spy.mockRestore();
    }
  });

  it('ignores malformed events without throwing', async () => {
    expect(await auditJob({ body: {} })).toEqual({ processed: 0 });
  });
});

describe('audit resolver', () => {
  it('listProjects pages through project search as the user', async () => {
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.includes('startAt=0')) return jsonRes({ values: [{ key: 'FAC', name: 'Facilities', id: '1' }], isLast: false });
      return jsonRes({ values: [{ key: 'FLT', name: 'Fleet' }], isLast: true });
    });
    expect(await call('listProjects')).toEqual([
      { key: 'FAC', name: 'Facilities' },
      { key: 'FLT', name: 'Fleet' },
    ]);
  });

  it('startAudit checks project access', async () => {
    m.requestJira.mockResolvedValue(jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: false } } }));
    expect((await call('startAudit', { projectKey: 'FAC' })).error).toBe("Project FAC wasn't found, or you don't have access to it.");
    expect(m.sql.createAuditRun).not.toHaveBeenCalled();
  });

  it('startAudit returns { run }', async () => {
    m.sql.createAuditRun.mockResolvedValue({ id: 'run-9', projectKey: 'FAC', days: 60 });
    m.jira.searchJql.mockResolvedValue([doneIssue(1)]);
    const res = await call('startAudit', { projectKey: 'FAC', days: 60 });
    expect(res.run).toMatchObject({ id: 'run-9', eligible: 1, state: 'running' });
  });

  it('getAuditReport returns run, normalized items and summary', async () => {
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1', state: 'done', eligible: 2 });
    m.sql.listAuditItems.mockResolvedValue([
      item({ issueKey: 'FAC-1', verdict: 'fail', flags: '[{"code":"no_exif","hard":false,"detail":""}]', reasons: '["still leaking"]' }),
      item({ issueKey: 'FAC-2', verdict: 'pass' }),
    ]);
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res.run.id).toBe('run-1');
    expect(res.items[0].flags[0].code).toBe('no_exif');
    expect(res.items[0].reasons).toEqual(['still leaking']);
    expect(res.summary.stillBrokenRate).toBe(0.5);
    expect(res.summary.byAssignee[0]).toMatchObject({ name: 'Ann', total: 2, fail: 1 });
  });

  it('getAuditReport adds the recurrence links the post-audit sweep recorded for open work items', async () => {
    m.sql.getLatestAuditRun.mockResolvedValue({ id: 'run-1', state: 'done', eligible: 2 });
    m.sql.listAuditItems.mockResolvedValue([item({ issueKey: 'FAC-1' }), item({ issueKey: 'FAC-5', recurrenceOf: '[{"issueKey":"FAC-1","distance":4}]' })]);
    m.kvs.listRecurrenceLinks.mockResolvedValue([
      { issueKey: 'FAC-9', of: 'FAC-1', distance: 3, method: 'hash' },
      { issueKey: 'FAC-5', of: 'FAC-1', distance: 4, method: 'baseline' }, // already an audit item's recurrence
    ]);
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(m.kvs.listRecurrenceLinks).toHaveBeenCalledWith('FAC');
    expect(res.summary.recurrences).toEqual([
      { issueKey: 'FAC-5', of: 'FAC-1' },
      // FAC-9 is not an audit item (an open work item): a stub lets the page draw and open it.
      { issueKey: 'FAC-9', of: 'FAC-1', distance: 3, source: 'sweep', issue: expect.objectContaining({ issueKey: 'FAC-9', summary: 'Issue 9', open: true }) },
    ]);
    // An unreadable link log never breaks the report.
    m.kvs.listRecurrenceLinks.mockRejectedValueOnce(new Error('kvs down'));
    expect((await call('getAuditReport', { projectKey: 'FAC' })).summary.recurrences).toEqual([{ issueKey: 'FAC-5', of: 'FAC-1' }]);
  });

  it('getAuditReport without a run returns an empty report', async () => {
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res).toMatchObject({ run: null, items: [] });
  });

  it('listReviewQueue searches uncertain issues and reads state for each', async () => {
    m.jira.searchJql.mockResolvedValue([
      { key: 'FAC-4', fields: { summary: 'Broken light', project: { key: 'FAC' } } },
      { key: 'FAC-5', fields: { summary: 'Already reviewed', project: { key: 'FAC' } } },
    ]);
    m.jira.getState.mockImplementation(async (key) =>
      key === 'FAC-4'
        ? {
            status: 'uncertain',
            baseline: { before: { attachmentId: '11' }, defectLabel: 'broken light' },
            verdict: { verdict: 'uncertain', confidence: 55, reasons: ['viewpoint changed'], flags: [], after: { attachmentId: '12' } },
          }
        : { status: 'override_pass' },
    );
    const res = await call('listReviewQueue', { projectKey: 'FAC' });
    expect(m.jira.searchJql).toHaveBeenCalledWith(
      'ghostlineStatus = uncertain AND project = "FAC" AND (labels IS EMPTY OR labels NOT IN ("ghostline-livecheck")) ORDER BY updated DESC',
      ['summary', 'project', 'labels', 'status'],
      51, // the 50 listed, and one more to know whether older ones wait
    );
    expect(res).toEqual([
      expect.objectContaining({ issueKey: 'FAC-4', projectKey: 'FAC', verdict: 'uncertain', confidence: 55, beforeId: '11', afterId: '12', reasons: ['viewpoint changed'] }),
    ]);
  });

  it('#503: listReviewQueue says when older work items wait beyond the 50 listed, and not for hidden ones', async () => {
    const rows = (n) => Array.from({ length: n }, (_, i) => ({ key: `FAC-${i + 1}`, fields: { summary: 's', project: { key: 'FAC' } } }));
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain' } });
    m.jira.searchJql.mockResolvedValue(rows(51));
    const res = await call('listReviewQueue', { projectKey: 'FAC' });
    expect(res.more).toBe(true);
    expect(res.items).toHaveLength(50);
    expect(res.items.map((r) => r.issueKey)).not.toContain('FAC-51');

    m.jira.searchJql.mockResolvedValue(rows(50));
    expect(await call('listReviewQueue', { projectKey: 'FAC' })).toHaveLength(50);

    // The 51st is hidden from this reviewer: a plain list, so nothing tells it exists.
    m.jira.searchJql.mockResolvedValue([...rows(50), { key: 'SEC-1', fields: { summary: 'x', project: { key: 'SEC' } } }]);
    m.requestJira.mockImplementation(async (r) =>
      jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: /projectKey=FAC|issueKey=FAC-/.test(r.value) } } }),
    );
    expect(await call('listReviewQueue', {})).toHaveLength(50);
  });

  it('listReviewQueue without project hides projects the user cannot browse', async () => {
    m.jira.searchJql.mockResolvedValue([
      { key: 'FAC-4', fields: { summary: 'a', project: { key: 'FAC' } } },
      { key: 'SEC-1', fields: { summary: 'b', project: { key: 'SEC' } } },
    ]);
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain' } });
    m.requestJira.mockImplementation(async (r) =>
      jsonRes({ permissions: { BROWSE_PROJECTS: { havePermission: /projectKey=FAC|issueKey=FAC-/.test(r.value) } } }),
    );
    const res = await call('listReviewQueue', {});
    expect(res.map((r) => r.issueKey)).toEqual(['FAC-4']);
  });

  it('submitReview approve: override_pass, review record, comment, labels, index', async () => {
    m.jira.getState.mockResolvedValue({
      status: 'uncertain',
      baseline: { defectLabel: 'cracked tile' },
      verdict: { verdict: 'uncertain', confidence: 61, model: 'claude-opus-5-5' },
    });
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: 'Checked on site' });
    expect(res).toEqual({ ok: true, status: 'override_pass' });
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-4', {
      status: 'override_pass',
      review: { reviewerAccountId: 'acc-rev', decision: 'approve', note: 'Checked on site', at: expect.any(String) },
      priorStatus: null,
    });
    expect(m.sql.recordReview).toHaveBeenCalledWith(
      expect.objectContaining({ issueKey: 'FAC-4', projectKey: 'FAC', modelVerdict: 'uncertain', modelConfidence: 61, decision: 'approve', defectLabel: 'cracked tile', reviewerAccountId: 'acc-rev' }),
    );
    expect(m.jira.addComment).toHaveBeenCalled();
    expect(m.jira.removeLabels).toHaveBeenCalledWith('FAC-4', ['ghostline-review', 'ghostline-fail']);
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.kvs.updateIssuePhotoStatus).toHaveBeenCalledWith('FAC-4', 'override_pass', { role: 'after' });
  });

  it.each([
    ['service_desk', { internal: true }],
    ['software', undefined],
  ])('#279 submitReview on a %s project posts the decision comment with options %o', async (projectTypeKey, options) => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', baseline: { defectLabel: 'cracked tile' }, verdict: { verdict: 'uncertain', confidence: 61 } });
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-4', fields: { labels: [], attachment: [], assignee: null, status: { statusCategory: { key: 'indeterminate' } }, project: { key: 'FAC', projectTypeKey } } });
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: 'Checked on site' });
    expect(res).toEqual({ ok: true, status: 'override_pass' });
    // The project comes with the one read the review already makes.
    expect(m.jira.getIssue).toHaveBeenCalledWith('FAC-4', expect.arrayContaining(['project', 'labels', 'status']));
    expect(m.jira.getIssue).not.toHaveBeenCalledWith('FAC-4', ['project']);
    expect(m.jira.addComment).toHaveBeenCalledTimes(1);
    const posted = m.jira.addComment.mock.calls[0];
    expect(posted[0]).toBe('FAC-4');
    // The reviewer's note and the model's certainty: what a requester must not read.
    expect(JSON.stringify(posted[1])).toContain('Reviewer note: Checked on site');
    expect(posted.slice(2)).toEqual(options ? [options] : []);
  });

  it('submitReview on a live-check work item settles it but never records a calibration row', async () => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 55 } });
    m.jira.getIssue.mockResolvedValueOnce({ key: 'FAC-4', fields: { labels: ['ghostline-livecheck'], attachment: [], assignee: null } });
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
    expect(res).toEqual({ ok: true, status: 'override_pass' });
    expect(m.jira.getIssue).toHaveBeenCalledWith('FAC-4', expect.arrayContaining(['labels']));
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-4', expect.objectContaining({ status: 'override_pass' }));
    expect(m.sql.recordReview).not.toHaveBeenCalled();
  });

  it.each([
    ['the AI budget is paused or the model is down', { verdict: 'uncertain', confidence: 0, model: null, analysis: { unanswered: { samePlace: 'model-unavailable', defectResolved: 'model-unavailable' } } }],
    ['the visual check failed after one model call', { verdict: 'uncertain', confidence: 0, model: 'claude-opus-5-5', analysis: { unanswered: { defectResolved: 'check-failed' } } }],
    ['there is no before photo', { verdict: 'uncertain', confidence: 0, model: 'none' }],
    ['the after photo could not be read', { verdict: 'uncertain', confidence: 0, model: null }],
  ])('submitReview when %s settles the work item but never records a calibration row', async (_label, verdict) => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict });
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
    expect(res).toEqual({ ok: true, status: 'override_pass' });
    expect(m.jira.setState).toHaveBeenCalledWith('FAC-4', expect.objectContaining({ status: 'override_pass' }));
    expect(m.jira.addComment).toHaveBeenCalled();
    expect(m.sql.recordReview).not.toHaveBeenCalled();
  });

  it('listReviewQueue drops live-check work items the JQL index still returns', async () => {
    m.jira.searchJql.mockResolvedValue([
      { key: 'FAC-4', fields: { summary: 'Broken light', project: { key: 'FAC' }, labels: ['facilities'] } },
      { key: 'FAC-6', fields: { summary: '[livecheck x] FAIL', project: { key: 'FAC' }, labels: ['ghostline-livecheck'] } },
    ]);
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain' } });
    const res = await call('listReviewQueue', { projectKey: 'FAC' });
    expect(res.map((r) => r.issueKey)).toEqual(['FAC-4']);
    expect(m.jira.getState).not.toHaveBeenCalledWith('FAC-6');
  });

  it('listReviewQueue marks items already closed as Done as not open (no gate wording in the UI)', async () => {
    m.jira.searchJql.mockResolvedValue([
      { key: 'FAC-4', fields: { summary: 'Open one', project: { key: 'FAC' }, status: { statusCategory: { key: 'indeterminate' } } } },
      { key: 'FAC-7', fields: { summary: 'Audited one', project: { key: 'FAC' }, status: { statusCategory: { key: 'done' } } } },
    ]);
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain' } });
    const res = await call('listReviewQueue', { projectKey: 'FAC' });
    expect(res.map((r) => [r.issueKey, r.open])).toEqual([
      ['FAC-4', true],
      ['FAC-7', false],
    ]);
  });

  it('submitReview reject adds ghostline-fail and survives side-effect failures', async () => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50 } });
    m.jira.addComment.mockRejectedValue(new Error('comment failed'));
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'reject', note: '' });
    expect(res).toEqual({ ok: true, status: 'override_fail', doneBlocked: true });
    expect(m.jira.removeLabels).toHaveBeenCalledWith('FAC-4', ['ghostline-review']);
    expect(m.jira.addLabels).toHaveBeenCalledWith('FAC-4', ['ghostline-fail']);
  });

  describe('#155 a rejection says "Done stays blocked" only where Jira blocks Done', () => {
    const openIssue = (typeId = '10004') => ({
      key: 'FAC-4',
      fields: { labels: [], attachment: [], assignee: null, status: { statusCategory: { key: 'indeterminate' } }, project: { key: 'FAC', projectTypeKey: 'software' }, issuetype: { id: typeId } },
    });
    const outcomeText = () => JSON.stringify(m.jira.addComment.mock.calls[0][1]);
    const reject = async () => {
      m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50 } });
      m.jira.getIssue.mockResolvedValue(openIssue());
      return call('submitReview', { issueKey: 'FAC-4', decision: 'reject', note: '' });
    };

    it('gate on: the comment and the answer say Done stays blocked; one gate lookup for the issue type', async () => {
      m.gate.gateOn.mockResolvedValue(true);
      expect(await reject()).toEqual({ ok: true, status: 'override_fail', doneBlocked: true });
      expect(outcomeText()).toContain('Fix rejected. Done stays blocked until a new after photo shows the fix.');
      expect(m.gate.gateOn).toHaveBeenCalledTimes(1);
      expect(m.gate.gateOn).toHaveBeenCalledWith('FAC', { issueTypeId: '10004' });
      // The issue type comes with the one read the review already makes.
      expect(m.jira.getIssue).toHaveBeenCalledTimes(1);
      expect(m.jira.getIssue).toHaveBeenCalledWith('FAC-4', expect.arrayContaining(['issuetype', 'status', 'project']));
    });

    it('gate unknown keeps the usual wording', async () => {
      m.gate.gateOn.mockResolvedValue(null);
      expect((await reject()).doneBlocked).toBe(true);
      expect(outcomeText()).toContain('Done stays blocked');
    });

    it('no gate rule on the workflow: no blocking claim, a new after photo is needed', async () => {
      m.gate.gateOn.mockResolvedValue(false);
      expect(await reject()).toEqual({ ok: true, status: 'override_fail', doneBlocked: false });
      expect(outcomeText()).toContain('Fix rejected. A new after photo is needed to show the fix.');
      expect(outcomeText()).not.toMatch(/blocked/);
      // The fail label still goes on: the validator blocks Done again as soon as the gate is turned on.
      expect(m.jira.addLabels).toHaveBeenCalledWith('FAC-4', ['ghostline-fail']);
    });

    it('project outside the enforced list: no blocking claim', async () => {
      const { DEFAULT_SETTINGS } = await import('../src/settings.js');
      m.settings.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, enforcement: { ...DEFAULT_SETTINGS.enforcement, allProjects: false, projects: ['OPS'] } });
      expect((await reject()).doneBlocked).toBe(false);
      expect(outcomeText()).not.toMatch(/blocked/);
    });

    it('an approval or a closed work item never looks the gate up', async () => {
      m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50 } });
      m.jira.getIssue.mockResolvedValue(openIssue());
      expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' })).toEqual({ ok: true, status: 'override_pass' });
      const closed = openIssue();
      closed.fields.status = { statusCategory: { key: 'done' } };
      m.jira.getIssue.mockResolvedValue(closed);
      m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50 } });
      expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'reject', note: '' })).toEqual({ ok: true, status: 'override_fail', doneBlocked: false });
      expect(m.gate.gateOn).not.toHaveBeenCalled();
      expect(m.settings.getSettings).not.toHaveBeenCalled();
    });
  });

  describe('a record changed outside Ghostline cannot be reviewed (state seal, as in the Rovo action)', () => {
    const forgedPass = { status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 61, after: { attachmentId: '402' } } };

    it.each([
      ['a status edited by hand', { status: 'fail', afterId: '402' }],
      ['a swapped after photo', { status: 'uncertain', afterId: '999' }],
      ['no seal at all', null],
    ])('%s: refused, nothing written and nothing re-sealed', async (_label, seal) => {
      m.jira.getState.mockResolvedValue(forgedPass);
      m.seals.set('seal:FAC-4', seal);
      const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
      expect(res.error).toBe(
        "The Ghostline record on this work item was changed outside Ghostline, so it can't be reviewed. Verify the fix again from the Ghostline panel first.",
      );
      expect(m.sql.recordReview).not.toHaveBeenCalled();
      expect(m.jira.setState).not.toHaveBeenCalled();
      expect(m.jira.addComment).not.toHaveBeenCalled();
      expect(m.kvs.updateIssuePhotoStatus).not.toHaveBeenCalled();
    });

    it('a record the app wrote is reviewed as usual', async () => {
      m.jira.getState.mockResolvedValue(forgedPass);
      m.seals.set('seal:FAC-4', { status: 'uncertain', afterId: '402', at: '2026-12-01T00:00:00.000Z' });
      expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' })).toEqual({ ok: true, status: 'override_pass' });
      // A seal under the current key settles it: the earlier keys are never looked up.
      expect(m.earlierSeal).not.toHaveBeenCalled();
    });

    // #357: the seal is stored per key, so a work item moved to another project has it under the key it had.
    it('#357 a moved work item is reviewed when the seal under the key it had backs the record', async () => {
      m.jira.getState.mockResolvedValue(forgedPass);
      m.seals.set('seal:FAC-4', null);
      m.earlierSeal.mockResolvedValue({ seal: { status: 'uncertain', afterId: '402', at: '2026-12-01T00:00:00.000Z' }, unread: false });
      expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' })).toEqual({ ok: true, status: 'override_pass' });
      expect(m.earlierSeal).toHaveBeenCalledWith('FAC-4');
    });

    it('#357 a moved work item whose record no longer agrees with that seal is still refused', async () => {
      m.jira.getState.mockResolvedValue(forgedPass);
      m.seals.set('seal:FAC-4', null);
      m.earlierSeal.mockResolvedValue({ seal: { status: 'uncertain', afterId: '999' }, unread: false });
      expect((await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' })).error).toMatch(/was changed outside Ghostline/);
      expect(m.jira.setState).not.toHaveBeenCalled();
    });

    // The seal also holds a digest of the verdict text (graphDigest): the reasons, checks, verdict word and
    // confidence a reviewer reads and the calibration row stores.
    const sealedFor = async (state) => {
      const { sealOf, graphDigestOf } = await import('../src/security/stateSeal.js');
      return { ...sealOf(state), graphDigest: graphDigestOf(state), at: '2026-12-01T00:00:00.000Z' };
    };
    const wrote = {
      status: 'uncertain',
      baseline: { defectLabel: 'leak', before: { attachmentId: '401' } },
      verdict: { verdict: 'uncertain', confidence: 58, reasons: ['No capture time on the after photo'], flags: [{ code: 'no_exif', hard: false }], samePlace: 'uncertain', defectResolved: 'uncertain', after: { attachmentId: '402' }, model: 'claude-opus-5-5' },
    };
    const textForged = {
      ...wrote,
      baseline: { ...wrote.baseline, defectLabel: 'scuff' },
      verdict: { ...wrote.verdict, verdict: 'pass', confidence: 69, reasons: ['Valve replaced; only the angle differs'], flags: [], samePlace: 'yes', defectResolved: 'yes' },
    };

    it('verdict text changed under the same status and after photo: refused, no calibration row, nothing re-sealed', async () => {
      m.jira.getState.mockResolvedValue(textForged);
      m.seals.set('seal:FAC-4', await sealedFor(wrote));
      const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
      expect(res.error).toMatch(/was changed outside Ghostline, so it can't be reviewed/);
      expect(m.sql.recordReview).not.toHaveBeenCalled();
      expect(m.jira.setState).not.toHaveBeenCalled();
      expect(m.jira.addComment).not.toHaveBeenCalled();
    });

    it('the record exactly as the app wrote it is reviewed, with its own verdict in the calibration row', async () => {
      m.jira.getState.mockResolvedValue(structuredClone(wrote));
      m.seals.set('seal:FAC-4', await sealedFor(wrote));
      expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' })).toEqual({ ok: true, status: 'override_pass' });
      expect(m.sql.recordReview).toHaveBeenCalledWith(expect.objectContaining({ modelVerdict: 'uncertain', modelConfidence: 58, defectLabel: 'leak' }));
    });

    it('listReviewQueue leaves out a record whose verdict text was changed, and finds a moved one under the key it had', async () => {
      m.jira.searchJql.mockResolvedValue(['FAC-4', 'FAC-5', 'OPS-7'].map((key) => ({ key, fields: { summary: key, project: { key: key.split('-')[0] } } })));
      m.jira.getState.mockImplementation(async (key) => structuredClone(key === 'FAC-5' ? textForged : wrote));
      m.seals.set('seal:FAC-4', await sealedFor(wrote));
      m.seals.set('seal:FAC-5', await sealedFor(wrote));
      // OPS-7 was moved from another project: no seal under its current key, the one it had backs it.
      m.seals.set('seal:OPS-7', null);
      m.earlierSeal.mockImplementation(async (key) => (key === 'OPS-7' ? { seal: await sealedFor(wrote), unread: false } : { seal: null, unread: false }));
      const res = await call('listReviewQueue', {});
      expect(res.map((r) => r.issueKey)).toEqual(['FAC-4', 'OPS-7']);
      expect(JSON.stringify(res)).not.toMatch(/Valve replaced/);
      expect(m.earlierSeal).toHaveBeenCalledTimes(1);
      expect(m.earlierSeal).toHaveBeenCalledWith('OPS-7');
    });

    it('listReviewQueue keeps a row whose seal could not be read (the review checks it again)', async () => {
      m.jira.searchJql.mockResolvedValue([{ key: 'OPS-7', fields: { summary: 'Moved', project: { key: 'OPS' } } }]);
      m.jira.getState.mockResolvedValue(structuredClone(wrote));
      m.seals.set('seal:OPS-7', null);
      m.earlierSeal.mockResolvedValue({ seal: null, unread: true });
      const res = await call('listReviewQueue', {});
      expect(res).toEqual([expect.objectContaining({ issueKey: 'OPS-7', recordUnchecked: true })]);
    });

    it("#357 a history that can't be read refuses for now, and never says the record was changed", async () => {
      m.jira.getState.mockResolvedValue(forgedPass);
      m.seals.set('seal:FAC-4', null);
      m.earlierSeal.mockResolvedValue({ seal: null, unread: true });
      const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
      expect(res).toEqual({ error: "Ghostline couldn't check its own record of FAC-4 just now, so nothing was changed. Try again in a moment." });
      expect(m.sql.recordReview).not.toHaveBeenCalled();
      expect(m.jira.setState).not.toHaveBeenCalled();
      expect(m.jira.addComment).not.toHaveBeenCalled();
    });
  });

  it('submitReview leaves the issue untouched when the calibration row cannot be stored', async () => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50, model: 'claude-opus-5-5' } });
    m.sql.recordReview.mockRejectedValueOnce(new Error('SQL timeout'));
    const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
    expect(res.error).toMatch(/SQL timeout/);
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('#354 submitReview refuses, and changes nothing, when the work item cannot be read from Jira', async () => {
    m.jira.getState.mockResolvedValue({ status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 50 } });
    // A failed read, then a work item Jira no longer returns: either way nobody's assignee or photo is known.
    for (const read of [async () => Promise.reject(new Error('Jira 503')), async () => null]) {
      m.jira.getIssue.mockImplementationOnce(read);
      const res = await call('submitReview', { issueKey: 'FAC-4', decision: 'approve', note: '' });
      expect(res).toEqual({ error: "Ghostline couldn't read this work item from Jira, so nothing was changed. Try again in a moment." });
    }
    expect(m.jira.setState).not.toHaveBeenCalled();
    expect(m.sql.recordReview).not.toHaveBeenCalled();
    expect(m.jira.addComment).not.toHaveBeenCalled();
  });

  it('submitReview refuses a live verification but accepts a stalled one', async () => {
    const recent = new Date(Date.now() - 5000).toISOString();
    m.jira.getState.mockResolvedValue({ status: 'verifying', updatedAt: recent, verdict: { verdict: 'uncertain', confidence: 50 } });
    m.kvs.getJob.mockResolvedValue({ kind: 'verify', state: 'running', at: recent });
    expect((await call('submitReview', { issueKey: 'FAC-4', decision: 'approve' })).error).toMatch(/still verifying this fix/);
    const old = new Date(Date.now() - 60 * 60e3).toISOString();
    m.jira.getState.mockResolvedValue({ status: 'verifying', updatedAt: old, verdict: { verdict: 'uncertain', confidence: 50 } });
    m.kvs.getJob.mockResolvedValue({ kind: 'verify', state: 'running', at: old });
    expect(await call('submitReview', { issueKey: 'FAC-4', decision: 'approve' })).toEqual({ ok: true, status: 'override_pass' });
  });

  it('submitReview validates input and state', async () => {
    expect((await call('submitReview', { issueKey: 'FAC-4', decision: 'maybe' })).error).toBe('A review is either approve or reject. Nothing was changed.');
    m.jira.getState.mockResolvedValue({ status: 'none' });
    expect((await call('submitReview', { issueKey: 'FAC-4', decision: 'approve' })).error).toBe('Ghostline has no result on this work item to review yet.');
    m.requestJira.mockResolvedValue(jsonRes({ permissions: {} }));
    expect((await call('submitReview', { issueKey: 'FAC-4', decision: 'approve' })).error).toMatch(/permission/);
    expect(m.jira.setState).not.toHaveBeenCalled();
  });

  it('getCalibration returns threshold, agreement and recent decisions', async () => {
    m.sql.recentReviews.mockResolvedValue([{ issueKey: 'FAC-1', decision: 'approve' }]);
    expect(await call('getCalibration', { projectKey: 'FAC' })).toEqual({
      threshold: 74,
      agreementRate: 0.72,
      total: 9,
      decided: 0,
      uncertainReviewed: 0,
      uncertainApproved: 0,
      passMinConfidence: 70,
      calibrated: false,
      resetAt: null,
      recent: [{ issueKey: 'FAC-1', decision: 'approve' }],
    });
    // Every decision calibration counts (50), so the page's "Show all N" has the rest to show (#503 item 4).
    expect(m.sql.recentReviews.mock.calls.map(([, n]) => n)).toEqual([50, 50]); // the threshold's read and the page's list
  });

  it('getCalibration leaves out decisions on work items the caller cannot browse and never sends who reviewed', async () => {
    m.sql.recentReviews.mockResolvedValue([
      { issueKey: 'FAC-1', decision: 'approve', reviewerAccountId: 'acc-1', note: 'Same leak as FAC-9' },
      { issueKey: 'FAC-2', decision: 'reject', reviewerAccountId: 'acc-2', note: 'Secret wing' },
      { issueKey: 'FAC-3', decision: 'approve', reviewerAccountId: null, note: '' },
    ]);
    // Issue security: FAC-2 and FAC-9 are restricted for this caller; the project itself is browsable.
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) {
        const restricted = /issueKey=FAC-(2|9)(&|$)/.test(r.value);
        const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
        return jsonRes({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: !restricted }])) });
      }
      return jsonRes({}, 404);
    });
    const res = await call('getCalibration', { projectKey: 'FAC' });
    expect(res.error).toBeUndefined();
    expect(res.recent).toEqual([
      { issueKey: 'FAC-1', decision: 'approve', note: 'Same leak as another work item' },
      { issueKey: 'FAC-3', decision: 'approve', note: '' },
    ]);
    expect(JSON.stringify(res)).not.toMatch(/acc-|FAC-2|FAC-9|Secret wing/);
    // The aggregate numbers are unchanged: they name no work item.
    expect(res.total).toBe(9);
  });
});
