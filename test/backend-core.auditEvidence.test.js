import { describe, it, expect, vi, beforeEach } from 'vitest';

// Real store/sql.js + jobs/audit.js + resolvers/audit.js over a recording @forge/sql mock.
const sqlState = vi.hoisted(() => ({ ddl: [], stmts: [], results: [] }));
vi.mock('@forge/sql', () => {
  const sql = {
    executeDDL: vi.fn(async (q) => {
      sqlState.ddl.push(q);
      return { rows: [] };
    }),
    prepare: vi.fn((query) => {
      const stmt = {
        query,
        params: [],
        bindParams: vi.fn((...p) => {
          stmt.params = p;
          return stmt;
        }),
        execute: vi.fn(async () => {
          sqlState.stmts.push({ query, params: stmt.params });
          return { rows: sqlState.results.length ? sqlState.results.shift() : [] };
        }),
      };
      return stmt;
    }),
  };
  return { sql, default: sql };
});

const m = vi.hoisted(() => ({
  requestJira: vi.fn(),
  jira: { getIssue: vi.fn(), getState: vi.fn(async () => null), searchJql: vi.fn(async () => []) },
  verify: { runVerify: vi.fn() },
}));
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('@forge/events', () => ({ Queue: class { async push() { return { jobId: 'j' }; } } }));
vi.mock('../src/pipeline/jira.js', async (importOriginal) => ({ ...(await importOriginal()), ...m.jira }));
vi.mock('../src/jobs/verify.js', () => m.verify);
vi.mock('../src/pipeline/recurrence.js', () => ({ findRecurrenceCandidates: vi.fn(async () => []) }));

const store = await import('../src/store/sql.js');
const { auditOne, buildItemEvidence } = await import('../src/jobs/audit.js');
const { auditResolver } = await import('../src/resolvers/audit.js');

const call = (functionKey, payload) => auditResolver({ call: { functionKey, payload }, context: {} }, { principal: { accountId: 'acc' } });

const VERDICT = {
  verdict: 'fail',
  confidence: 91,
  samePlace: 'yes',
  defectResolved: 'no',
  claimSupported: 'uncertain',
  reasons: ['Crack still visible', 'Same tile', 'Comment claims a fix', 'fourth reason'],
  flags: [{ code: 'exif_missing', hard: false, detail: 'No capture time' }],
  afterRegionBox: { x1: 10.4, y1: 20, x2: 110, y2: 90 },
  remainingDefectBox: { x1: 30, y1: 40, x2: 60, y2: 70 },
  after: { attachmentId: '202', analysedSize: { width: 1568, height: 1176 } },
  model: 'claude-sonnet-5-5',
  createdAt: '2026-12-10T10:00:00.000Z',
  analysis: { samePlaceConfidence: 93, resolvedConfidence: 91, claimConfidence: 0, beforeBox: { x1: 1, y1: 1, x2: 5, y2: 5 } },
};
const BASELINE = { defectLabel: 'cracked floor tile', defectBox: { x1: 100, y1: 120, x2: 400, y2: 380 }, before: { attachmentId: '101', analysedSize: { width: 1568, height: 1045 } } };

beforeEach(() => {
  sqlState.stmts.length = 0;
  sqlState.results.length = 0;
  m.requestJira.mockReset();
  m.requestJira.mockImplementation(async (r) => {
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const perms = new URLSearchParams(r.value.split('?')[1]).get('permissions').split(',');
      return { ok: true, status: 200, json: async () => ({ permissions: Object.fromEntries(perms.map((p) => [p, { havePermission: true }])) }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
});

describe('buildItemEvidence (pure)', () => {
  it('captures the three answers, confidences, boxes and analysed sizes', () => {
    const e = buildItemEvidence({ verdict: VERDICT, baseline: BASELINE });
    expect(e).toEqual({
      v: 1,
      answers: { samePlace: 'yes', defectResolved: 'no', claimSupported: 'uncertain' },
      confidences: { samePlace: 93, defectResolved: 91, claimSupported: 0 },
      defectLabel: 'cracked floor tile',
      before: { attachmentId: '101', analysedSize: { width: 1568, height: 1045 }, defectBox: { x1: 100, y1: 120, x2: 400, y2: 380 } },
      after: {
        attachmentId: '202',
        analysedSize: { width: 1568, height: 1176 },
        afterRegionBox: { x1: 10, y1: 20, x2: 110, y2: 90 },
        remainingDefectBox: { x1: 30, y1: 40, x2: 60, y2: 70 },
      },
      reasons: ['Crack still visible', 'Same tile', 'Comment claims a fix'],
      flags: [{ code: 'exif_missing', hard: false, detail: 'No capture time' }],
      model: 'claude-sonnet-5-5',
      verdictAt: '2026-12-10T10:00:00.000Z',
    });
  });

  it('tolerates missing analysis / baseline and invalid boxes', () => {
    const e = buildItemEvidence({ verdict: { verdict: 'uncertain', samePlace: 'maybe', afterRegionBox: { x1: 5, y1: 5, x2: 1, y2: 1 }, flags: ['reused_photo'] } });
    expect(e.answers.samePlace).toBe(null);
    expect(e.confidences).toEqual({ samePlace: null, defectResolved: null, claimSupported: null });
    expect(e.before).toEqual({ attachmentId: null, analysedSize: null, defectBox: null });
    expect(e.after.afterRegionBox).toBe(null);
    expect(e.flags).toEqual([{ code: 'reused_photo', hard: false, detail: '' }]);
    // Falls back to the pair step's refined before box when the baseline has none.
    expect(buildItemEvidence({ verdict: VERDICT, baseline: { before: null } }).before.defectBox).toEqual({ x1: 1, y1: 1, x2: 5, y2: 5 });
    expect(buildItemEvidence({ verdict: null })).toBe(null);
  });
});

describe('audit_item_evidence storage', () => {
  it('schema adds the evidence table with an idempotent CREATE TABLE IF NOT EXISTS (no ALTER)', () => {
    const ddl = store.SCHEMA.find((q) => q.includes('audit_item_evidence'));
    expect(ddl).toMatch(/CREATE TABLE IF NOT EXISTS audit_item_evidence/);
    expect(ddl).toMatch(/PRIMARY KEY \(run_id, issue_key\)/);
    expect(store.SCHEMA.some((q) => /ALTER TABLE/i.test(q))).toBe(false);
  });

  it('auditOne stores the evidence next to the item and listAuditItems/getAuditItem return it', async () => {
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-7', fields: { summary: 'Cracked tile', assignee: { displayName: 'Tech' }, attachment: [] } });
    m.verify.runVerify.mockResolvedValue({ ok: true, verdict: VERDICT, baseline: BASELINE, recurrenceOf: [] });
    const item = await auditOne('run-1', 'FAC-7');
    expect(item.evidence.answers.defectResolved).toBe('no');

    const ev = sqlState.stmts.find((s) => s.query.includes('INSERT INTO audit_item_evidence'));
    expect(ev.params.slice(0, 2)).toEqual(['run-1', 'FAC-7']);
    expect(JSON.parse(ev.params[2]).before.defectBox).toEqual(BASELINE.defectBox);
    // The audit_items row itself is written first, unchanged.
    const idx = (q) => sqlState.stmts.findIndex((s) => s.query.includes(q));
    expect(idx('INSERT INTO audit_items')).toBeLessThan(idx('INSERT INTO audit_item_evidence'));

    sqlState.stmts.length = 0;
    sqlState.results.push(
      [{ id: 1, runId: 'run-1', issueKey: 'FAC-7', verdict: 'fail', flags: '[]', reasons: '[]' }, { id: 2, runId: 'run-1', issueKey: 'FAC-8', verdict: 'pass', flags: '[]', reasons: '[]' }],
      [{ issueKey: 'FAC-7', evidence: ev.params[2] }],
    );
    const [listed, older] = await store.listAuditItems('run-1');
    expect(listed.evidence.after.remainingDefectBox).toEqual({ x1: 30, y1: 40, x2: 60, y2: 70 });
    // Rows written before the table existed (or skipped items) have no evidence.
    expect(older.evidence).toBe(null);
    expect(sqlState.stmts[1].query).toMatch(/FROM audit_item_evidence WHERE run_id = \? AND issue_key > \?/);
    expect(sqlState.stmts[1].params).toEqual(['run-1', '']);
  });

  it('a skipped re-run clears stale evidence; omitting evidence leaves it alone', async () => {
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-9', fields: { summary: 's', attachment: [] } });
    m.verify.runVerify.mockResolvedValue({ ok: false, error: 'no after photo' });
    const item = await auditOne('run-1', 'FAC-9');
    expect(item.verdict).toBe('skipped');
    const cleared = sqlState.stmts.find((s) => s.query.includes('INSERT INTO audit_item_evidence'));
    expect(cleared.params).toEqual(['run-1', 'FAC-9', null]);

    sqlState.stmts.length = 0;
    await store.addAuditItem({ runId: 'r', issueKey: 'FAC-1', verdict: 'pass' });
    expect(sqlState.stmts.some((s) => s.query.includes('audit_item_evidence'))).toBe(false);
  });
});

describe('audit resolvers', () => {
  it('getAuditReport items carry evidence', async () => {
    const evidence = JSON.stringify(buildItemEvidence({ verdict: VERDICT, baseline: BASELINE }));
    sqlState.results.push(
      [{ id: 'run-1', projectKey: 'FAC', days: 30, state: 'done', counts: '{}', startedAt: '2026-12-01' }],
      [{ id: 1, runId: 'run-1', issueKey: 'FAC-7', verdict: 'fail', confidence: 91, flags: '[]', reasons: '["Crack still visible"]' }],
      [{ issueKey: 'FAC-7', evidence }],
    );
    const res = await call('getAuditReport', { projectKey: 'FAC' });
    expect(res.items[0].evidence.answers).toEqual({ samePlace: 'yes', defectResolved: 'no', claimSupported: 'uncertain' });
    expect(res.items[0].evidence.before.analysedSize).toEqual({ width: 1568, height: 1045 });
  });

  it('getAuditItem returns one item with evidence and rejects other projects', async () => {
    const evidence = JSON.stringify(buildItemEvidence({ verdict: VERDICT, baseline: BASELINE }));
    sqlState.results.push(
      [{ id: 'run-1', projectKey: 'FAC', days: 30, state: 'done', counts: '{}', startedAt: '2026-12-01' }],
      [{ id: 1, runId: 'run-1', issueKey: 'FAC-7', verdict: 'fail', flags: '[]', reasons: '[]' }],
      [{ evidence }],
    );
    const res = await call('getAuditItem', { projectKey: 'FAC', issueKey: 'FAC-7' });
    expect(res.run.id).toBe('run-1');
    expect(res.item.evidence.after.afterRegionBox).toEqual({ x1: 10, y1: 20, x2: 110, y2: 90 });
    const sel = sqlState.stmts.filter((s) => s.query.includes('AND issue_key = ?'));
    expect(sel.map((s) => s.params)).toEqual([
      ['run-1', 'FAC-7'],
      ['run-1', 'FAC-7'],
    ]);

    const bad = await call('getAuditItem', { projectKey: 'FAC', issueKey: 'OPS-1' });
    expect(bad.error).toMatch(/selected project/);
  });
});
