import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---- @forge/sql mock: records every statement and returns queued rows -------------------------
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

// ---- @forge/kvs mock: in-memory map with prefix queries + cursor paging ------------------------
const kv = vi.hoisted(() => new Map());
vi.mock('@forge/kvs', () => {
  const query = () => {
    const opts = { prefix: '', limit: 100, cursor: 0 };
    const qb = {
      where: (_p, cond) => ((opts.prefix = cond.value), qb),
      limit: (n) => ((opts.limit = n), qb),
      cursor: (c) => ((opts.cursor = Number(c)), qb),
      getMany: async () => {
        const all = [...kv.entries()].filter(([k]) => k.startsWith(opts.prefix)).sort(([a], [b]) => a.localeCompare(b));
        const page = all.slice(opts.cursor, opts.cursor + opts.limit).map(([key, value]) => ({ key, value }));
        const next = opts.cursor + opts.limit < all.length ? String(opts.cursor + opts.limit) : undefined;
        return { results: page, nextCursor: next };
      },
    };
    return qb;
  };
  const kvs = {
    get: async (k) => kv.get(k),
    set: async (k, v, o) => {
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && kv.has(k)) throw new Error('KEY_ALREADY_EXISTS');
      kv.set(k, v);
    },
    delete: async (k) => void kv.delete(k),
    query,
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});

// ---- @forge/events mock -------------------------------------------------------------------------
const pushed = vi.hoisted(() => []);
const pushImpl = vi.hoisted(() => ({ fn: null }));
vi.mock('@forge/events', () => ({
  Queue: class {
    constructor({ key }) {
      this.key = key;
    }
    async push(events) {
      if (pushImpl.fn) return pushImpl.fn(this.key, events);
      pushed.push({ queue: this.key, events });
      return { jobId: `job-${pushed.length}` };
    }
  },
}));

import * as store from '../src/store/sql.js';
import { computeCalibration, isAgreement, buildRunUpdate, rowToRun, SCHEMA } from '../src/store/sql.js';
import { indexPhoto, listPhotoIndex, setJob, getJob, updateIssuePhotoStatus, projectOf, claimOnce } from '../src/store/kvs.js';
import { enqueueBaseline, enqueueVerify, enqueueAuditBatches, issueConcurrency, chunk } from '../src/jobs/enqueue.js';
import { rankCandidates, confirmRecurrences, findRecurrenceCandidates, keepDone, recycledBeforeMatches, baselineShowsDefect } from '../src/pipeline/recurrence.js';
import { QUEUES } from '../src/contracts.js';

beforeEach(() => {
  sqlState.ddl.length = 0;
  sqlState.stmts.length = 0;
  sqlState.results.length = 0;
  store._resetSchemaMemo();
  kv.clear();
  pushed.length = 0;
  pushImpl.fn = null;
});

describe('calibration math', () => {
  const d = (modelVerdict, decision) => ({ modelVerdict, decision });

  const meta = (o) => expect.objectContaining(o);

  it('defaults to 70 with fewer than 3 decisions', () => {
    expect(computeCalibration([])).toEqual({ threshold: 70, agreementRate: null, total: 0, decided: 0, uncertainReviewed: 0, uncertainApproved: 0 });
    expect(computeCalibration([d('pass', 'reject'), d('fail', 'approve')])).toEqual(meta({ threshold: 70, agreementRate: 0, total: 2 }));
  });

  it('agreement = approve a pass or reject a fail; uncertain verdicts are not agreement', () => {
    expect(isAgreement(d('pass', 'approve'))).toBe(true);
    expect(isAgreement(d('fail', 'reject'))).toBe(true);
    expect(isAgreement(d('pass', 'reject'))).toBe(false);
    expect(isAgreement(d('uncertain', 'approve'))).toBe(false);
    expect(isAgreement(d('uncertain', 'reject'))).toBe(false);
  });

  it('perfect agreement lowers the threshold: 70 + (0.8-1)*50 = 60', () => {
    expect(computeCalibration([d('pass', 'approve'), d('fail', 'reject'), d('pass', 'approve'), d('fail', 'reject')])).toEqual(
      meta({ threshold: 60, agreementRate: 1, total: 4, decided: 4 }),
    );
  });

  it('agreement is measured over pass/fail calls only', () => {
    const rows = [d('pass', 'approve'), d('pass', 'approve'), d('fail', 'reject'), d('fail', 'reject'), d('uncertain', 'approve')];
    expect(computeCalibration(rows)).toEqual(meta({ agreementRate: 1, total: 5, decided: 4, uncertainReviewed: 1 }));
  });

  it('frequent corrections raise the threshold and clamp at 90', () => {
    expect(computeCalibration([d('pass', 'reject'), d('pass', 'approve'), d('fail', 'reject')])).toEqual(meta({ threshold: 77, agreementRate: 0.667, total: 3 }));
    expect(computeCalibration([d('pass', 'reject'), d('pass', 'reject'), d('fail', 'approve'), d('fail', 'approve')]).threshold).toBe(90);
  });

  it('approving the review queue (uncertain verdicts) relaxes the bar instead of raising it', () => {
    const approvals = [d('uncertain', 'approve'), d('uncertain', 'approve'), d('uncertain', 'approve')];
    expect(computeCalibration(approvals)).toEqual({ threshold: 60, agreementRate: null, total: 3, decided: 0, uncertainReviewed: 3, uncertainApproved: 3 });
    const rejections = [d('uncertain', 'reject'), d('uncertain', 'reject'), d('uncertain', 'reject')];
    expect(computeCalibration(rejections).threshold).toBe(80);
    const mixed = [d('uncertain', 'approve'), d('uncertain', 'reject'), d('uncertain', 'approve'), d('uncertain', 'reject')];
    expect(computeCalibration(mixed).threshold).toBe(70);
  });

  it('calibration() queries the project window and applies the rule', async () => {
    sqlState.results.push([d('pass', 'approve'), d('fail', 'reject'), d('pass', 'approve')]);
    const r = await store.calibration('FAC');
    expect(r).toEqual(expect.objectContaining({ threshold: 60, agreementRate: 1, total: 3 }));
    const q = sqlState.stmts.at(-1);
    expect(q.query).toMatch(/FROM review_decisions/);
    expect(q.query).toMatch(/LIMIT 50/);
    expect(q.params).toEqual(['FAC']);
  });
});

describe('sql store', () => {
  it('ensureSchema runs the DDL once per invocation via executeDDL', async () => {
    await store.ensureSchema();
    await store.ensureSchema();
    expect(sqlState.ddl).toHaveLength(SCHEMA.length);
    expect(sqlState.ddl.every((q) => q.startsWith('CREATE TABLE IF NOT EXISTS'))).toBe(true);
    expect(sqlState.ddl.join('\n')).toMatch(/review_decisions[\s\S]*audit_runs[\s\S]*audit_items/);
  });

  it('recordReview binds every column in order', async () => {
    await store.recordReview({
      issueKey: 'FAC-7',
      projectKey: 'FAC',
      modelVerdict: 'uncertain',
      modelConfidence: 61.4,
      decision: 'approve',
      note: 'valve replaced, glare on photo',
      defectLabel: 'leaking valve',
      reviewerAccountId: 'acc-1',
      at: '2026-12-17T10:00:00.000Z',
    });
    const s = sqlState.stmts.at(-1);
    expect(s.query).toMatch(/^INSERT INTO review_decisions/);
    expect(s.params).toEqual(['FAC-7', 'FAC', 'uncertain', 61, 'approve', 'valve replaced, glare on photo', 'leaking valve', 'acc-1', '2026-12-17T10:00:00.000Z']);
  });

  it('recentReviews clamps n and aliases columns to camelCase', async () => {
    sqlState.results.push([{ issueKey: 'FAC-1', modelConfidence: '80', decision: 'reject' }]);
    const rows = await store.recentReviews('FAC', 9999);
    expect(rows[0].modelConfidence).toBe(80);
    const s = sqlState.stmts.at(-1);
    expect(s.query).toMatch(/LIMIT 200/);
    expect(s.query).toMatch(/issue_key AS issueKey/);
  });

  it('buildRunUpdate whitelists fields and serialises counts', () => {
    const u = buildRunUpdate('r1', { state: 'done', processed: 4.2, counts: { pass: 3 }, bogus: 1, finishedAt: 'T' });
    expect(u.query).toBe('UPDATE audit_runs SET state = ?, processed = ?, counts = ?, finished_at = ? WHERE id = ?');
    expect(u.params).toEqual(['done', 4, JSON.stringify({ pass: 3, fail: 0, uncertain: 0, skipped: 0 }), 'T', 'r1']);
    expect(buildRunUpdate('r1', { nope: 1 })).toBeNull();
  });

  it('createAuditRun inserts a queued run and returns the AuditRun shape', async () => {
    const run = await store.createAuditRun({ projectKey: 'FAC', days: 90 });
    expect(run).toMatchObject({ projectKey: 'FAC', days: 90, state: 'queued', processed: 0, counts: { pass: 0, fail: 0, uncertain: 0, skipped: 0 } });
    expect(run.id).toMatch(/^FAC-/);
    expect(sqlState.stmts.at(-1).query).toMatch(/^INSERT INTO audit_runs/);
  });

  it('rowToRun parses JSON counts and numbers', () => {
    expect(rowToRun({ id: 'r', projectKey: 'FAC', days: '30', state: 'done', total: '5', counts: '{"fail":2}', startedAt: 's' })).toMatchObject({
      days: 30,
      total: 5,
      counts: { pass: 0, fail: 2, uncertain: 0, skipped: 0 },
      finishedAt: null,
    });
  });

  it('addAuditItem upserts with JSON columns', async () => {
    await store.addAuditItem({ runId: 'r1', issueKey: 'FAC-1', verdict: 'fail', confidence: 95, flags: [{ code: 'x' }], reasons: ['a'], beforeId: 1, afterId: 2, recurrenceOf: 'FAC-0' });
    const s = sqlState.stmts.at(-1);
    expect(s.query).toMatch(/ON DUPLICATE KEY UPDATE/);
    expect(s.params.slice(0, 2)).toEqual(['r1', 'FAC-1']);
    expect(s.params[6]).toBe('[{"code":"x"}]');
    expect(s.params[10]).toBe('"FAC-0"');
  });

  it('listAuditItems pages by id', async () => {
    const page1 = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, issueKey: `FAC-${i}`, flags: '[]', reasons: '["r"]', recurrenceOf: null }));
    sqlState.results.push(page1, [{ id: 501, issueKey: 'FAC-X', flags: null, reasons: null, recurrenceOf: '"FAC-1"' }]);
    const items = await store.listAuditItems('r1');
    expect(items).toHaveLength(501);
    expect(items[0].reasons).toEqual(['r']);
    expect(items[500].recurrenceOf).toBe('FAC-1');
    const selects = sqlState.stmts.filter((s) => s.query.includes('FROM audit_items'));
    expect(selects.map((s) => s.params)).toEqual([
      ['r1', 0],
      ['r1', 500],
    ]);
  });

  it('recountAuditRun derives counts from items', async () => {
    sqlState.results.push(
      [
        { verdict: 'pass', n: 3, rec: 0 },
        { verdict: 'fail', n: 2, rec: 1 },
        { verdict: 'skipped', n: 1, rec: 0 },
      ],
      [], // update
      [{ id: 'r1', projectKey: 'FAC', days: 180, state: 'running', processed: 6, counts: '{"pass":3,"fail":2,"skipped":1}', recurrences: 1, startedAt: 's' }],
    );
    const run = await store.recountAuditRun('r1');
    const upd = sqlState.stmts.find((s) => s.query.startsWith('UPDATE audit_runs'));
    expect(upd.params).toEqual([6, JSON.stringify({ pass: 3, fail: 2, uncertain: 0, skipped: 1 }), 1, 'r1']);
    expect(run.processed).toBe(6);
  });
});

describe('kvs store', () => {
  it('indexes and lists photos per project with paging', async () => {
    for (let i = 0; i < 130; i++) await indexPhoto({ projectKey: 'FAC', issueKey: `FAC-${i}`, attachmentId: `${i}`, role: 'after', dhash: 'ffffffffffffffff', status: 'pass' });
    await indexPhoto({ issueKey: 'OPS-1', attachmentId: '1', role: 'before', dhash: '0000000000000000', status: 'baselined' });
    const list = await listPhotoIndex('FAC');
    expect(list).toHaveLength(130);
    expect(list[0]).toEqual({ issueKey: expect.any(String), attachmentId: expect.any(String), role: 'after', dhash: 'ffffffffffffffff', status: 'pass' });
    expect(kv.has('hash:OPS:OPS-1:1')).toBe(true);
  });

  it('updates the status of one issue only', async () => {
    await indexPhoto({ projectKey: 'FAC', issueKey: 'FAC-1', attachmentId: '1', role: 'before', dhash: 'a'.repeat(16), status: 'baselined' });
    await indexPhoto({ projectKey: 'FAC', issueKey: 'FAC-1', attachmentId: '2', role: 'after', dhash: 'b'.repeat(16), status: 'uncertain' });
    await indexPhoto({ projectKey: 'FAC', issueKey: 'FAC-12', attachmentId: '3', role: 'after', dhash: 'c'.repeat(16), status: 'uncertain' });
    expect(await updateIssuePhotoStatus('FAC-1', 'override_pass', { role: 'after' })).toBe(1);
    expect(kv.get('hash:FAC:FAC-1:2').status).toBe('override_pass');
    expect(kv.get('hash:FAC:FAC-12:3').status).toBe('uncertain');
  });

  it('job records round-trip', async () => {
    expect(await getJob('FAC-1')).toBeNull();
    await setJob('FAC-1', { kind: 'verify', state: 'error', error: 'x'.repeat(900) });
    const j = await getJob('FAC-1');
    expect(j).toMatchObject({ kind: 'verify', state: 'error' });
    expect(j.error).toHaveLength(500);
    expect(j.at).toBeTruthy();
  });

  it('projectOf', () => {
    expect(projectOf('FAC-12')).toBe('FAC');
    expect(projectOf('MY_PROJ-3')).toBe('MY_PROJ');
  });
});

describe('enqueue', () => {
  it('baseline/verify push ids only with a per-issue concurrency key and mark the job queued', async () => {
    await enqueueBaseline('FAC-1');
    await enqueueVerify('FAC-1', { afterAttachmentId: 55, mode: 'live' });
    expect(pushed[0]).toEqual({ queue: QUEUES.BASELINE, events: { body: { issueKey: 'FAC-1' }, concurrency: { key: 'issue-FAC-1', limit: 1 } } });
    expect(pushed[1].queue).toBe(QUEUES.VERIFY);
    expect(pushed[1].events.body).toEqual({ issueKey: 'FAC-1', mode: 'live', afterAttachmentId: '55' });
    expect((await getJob('FAC-1')).state).toBe('queued');
  });

  it('verify forwards the panel alignment score and capture source (clamped, validated)', async () => {
    await enqueueVerify('FAC-3', { afterAttachmentId: '7', alignmentScore: 1.4, captureSource: 'camera' });
    await enqueueVerify('FAC-4', { alignmentScore: 'nope', captureSource: 'screenshot' });
    expect(pushed.at(-2).events.body).toEqual({ issueKey: 'FAC-3', mode: 'live', afterAttachmentId: '7', alignmentScore: 1, captureSource: 'camera' });
    expect(pushed.at(-1).events.body).toEqual({ issueKey: 'FAC-4', mode: 'live' });
  });

  it('falls back to a plain push if concurrency is rejected', async () => {
    const calls = [];
    pushImpl.fn = (q, ev) => {
      calls.push(ev);
      if (ev.concurrency) throw Object.assign(new Error('bad settings'), { name: 'InvalidPushSettingsError' });
      return { jobId: 'j' };
    };
    expect(await enqueueVerify('FAC-2')).toEqual({ queued: true, jobId: 'j' });
    expect(calls).toHaveLength(2);
  });

  it('records a job error when the push fails', async () => {
    pushImpl.fn = () => {
      throw Object.assign(new Error('rate'), { name: 'RateLimitError' });
    };
    await expect(enqueueBaseline('FAC-3')).rejects.toThrow('rate');
    expect(await getJob('FAC-3')).toMatchObject({ state: 'error' });
  });

  it('audit batches: one key per event, deduped, ≤50 events per push, run concurrency key', async () => {
    const keys = Array.from({ length: 73 }, (_, i) => `FAC-${i}`);
    const r = await enqueueAuditBatches('run1', [...keys, 'FAC-0']);
    expect(r.batches).toBe(73);
    expect(pushed.map((p) => p.events.length)).toEqual([50, 23]);
    expect(pushed[0].events.every((e) => e.body.issueKeys.length === 1)).toBe(true);
    expect(pushed[0].events[0].body.auditRunId).toBe('run1');
    expect(pushed[0].events[0].concurrency).toEqual({ key: 'audit-run1', limit: 4 });
  });

  it('helpers', () => {
    expect(issueConcurrency('FAC 1')).toEqual({ key: 'issue-FAC_1', limit: 1 });
    expect(chunk([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});

describe('recurrence', () => {
  const H0 = '0000000000000000';
  const index = [
    { issueKey: 'FAC-1', attachmentId: '1', role: 'after', dhash: '0000000000000003', status: 'pass' }, // d=2
    { issueKey: 'FAC-1', attachmentId: '9', role: 'after', dhash: '000000000000000f', status: 'pass' }, // d=4 same issue
    { issueKey: 'FAC-2', attachmentId: '2', role: 'after', dhash: '0000000000000fff', status: 'override_pass' }, // d=12
    { issueKey: 'FAC-3', attachmentId: '3', role: 'after', dhash: '0000000000000000', status: 'fail' }, // Done only if Jira says so
    { issueKey: 'FAC-6', attachmentId: '7', role: 'after', dhash: '0000000000000001', status: 'closed' }, // d=1, closed as Done (no verdict)
    { issueKey: 'FAC-7', attachmentId: '8', role: 'after', dhash: '0000000000000000', status: 'baselined' }, // never a source
    { issueKey: 'FAC-4', attachmentId: '4', role: 'before', dhash: '0000000000000000', status: 'pass' }, // before role
    { issueKey: 'FAC-5', attachmentId: '5', role: 'after', dhash: 'ffffffffffffffff', status: 'pass' }, // d=64
    { issueKey: 'FAC-9', attachmentId: '6', role: 'after', dhash: '0000000000000000', status: 'pass' }, // excluded
  ];

  it('ranks after-photos of closed/judged work items by distance, one per issue', () => {
    expect(rankCandidates(index, { beforeHash: H0, excludeIssueKey: 'FAC-9' })).toEqual([
      { issueKey: 'FAC-3', attachmentId: '3', distance: 0, status: 'fail' },
      { issueKey: 'FAC-6', attachmentId: '7', distance: 1, status: 'closed' },
      { issueKey: 'FAC-1', attachmentId: '1', distance: 2, status: 'pass' },
      { issueKey: 'FAC-2', attachmentId: '2', distance: 12, status: 'override_pass' },
    ]);
    expect(rankCandidates(index, { beforeHash: H0, excludeIssueKey: 'FAC-9', maxDistance: 1 }).map((c) => c.issueKey)).toEqual(['FAC-3', 'FAC-6']);
  });

  const jiraIssue = (category, resolutiondate = null) => ({ fields: { status: { statusCategory: { key: category } }, resolutiondate } });

  it('keepDone: every candidate must be Done in Jira now (index status is not proof), resolved before the report', async () => {
    const cands = rankCandidates(index, { beforeHash: H0, excludeIssueKey: 'FAC-9' });
    // FAC-6 was indexed as 'closed' and then reopened: no longer a source. FAC-2 was resolved after the report.
    const jira = {
      'FAC-3': jiraIssue('done', '2026-11-01T00:00:00Z'),
      'FAC-6': jiraIssue('indeterminate'),
      'FAC-1': jiraIssue('done', '2026-10-01T00:00:00Z'),
      'FAC-2': jiraIssue('done', '2026-12-05T00:00:00Z'),
    };
    const lookup = vi.fn(async (k) => jira[k] ?? null);
    const kept = await keepDone(cands, { lookup, reportedAt: '2026-12-01T00:00:00Z' });
    expect(kept.map((c) => c.issueKey)).toEqual(['FAC-3', 'FAC-1']);
    expect(kept[0]).toMatchObject({ issueKey: 'FAC-3', resolved: '2026-11-01T00:00:00Z' });
    expect(lookup.mock.calls.map((c) => c[0])).toEqual(['FAC-3', 'FAC-6', 'FAC-1', 'FAC-2']);
    // Without a report time only the Done check applies; failed lookups drop the candidate.
    expect((await keepDone(cands, { lookup })).map((c) => c.issueKey)).toEqual(['FAC-3', 'FAC-1', 'FAC-2']);
    expect(await keepDone(cands, { lookup: async () => { throw new Error('403'); } })).toEqual([]);
  });

  it('accepts close hashes; loose ones need confirmation; the same picture is never a recurrence', async () => {
    const c = (issueKey, distance) => ({ issueKey, attachmentId: issueKey.slice(4), distance });
    const cands = [c('FAC-1', 6), c('FAC-2', 12)];
    expect(await confirmRecurrences(cands)).toEqual([{ issueKey: 'FAC-1', distance: 6, attachmentId: '1', method: 'hash' }]);
    const confirm = vi.fn(async () => ({ samePlace: 'yes' }));
    const r = await confirmRecurrences(cands, confirm);
    expect(r.map((x) => x.method)).toEqual(['hash', 'model']);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await confirmRecurrences(cands, async () => { throw new Error('x'); })).toHaveLength(1);
    // A new BEFORE ("broken") photo that is the same picture as an earlier AFTER ("fixed") photo is a
    // recycled photo: never linked, not even with a model "yes".
    const same = [c('FAC-3', 0), c('FAC-4', 4)];
    expect(await confirmRecurrences(same, async () => ({ samePlace: 'yes' }))).toEqual([]);
    expect(recycledBeforeMatches([...same, ...cands]).map((x) => x.issueKey)).toEqual(['FAC-3', 'FAC-4']);
    // Unless the baseline found the defect in the new BEFORE photo and the model confirms the place
    // (a thin crack barely moves the hash): never on the hash alone.
    expect(await confirmRecurrences(same, undefined, { defectPresent: true })).toEqual([]);
    const linked = await confirmRecurrences(same, async (x) => ({ samePlace: x.issueKey === 'FAC-3' ? 'yes' : 'no' }), { defectPresent: true });
    expect(linked).toEqual([{ issueKey: 'FAC-3', distance: 0, attachmentId: '3', method: 'model' }]);
    expect(recycledBeforeMatches(same, linked).map((x) => x.issueKey)).toEqual(['FAC-4']);
    expect(baselineShowsDefect({ defectBox: { x1: 1, y1: 1, x2: 2, y2: 2 }, model: 'claude-opus-5-5' })).toBe(true);
    expect(baselineShowsDefect({ defectBox: null, model: 'claude-opus-5-5' })).toBe(false);
    expect(baselineShowsDefect({ defectBox: { x1: 1 }, model: 'none' })).toBe(false);
    // Out of time: no model check is started and the result says so.
    const late = await confirmRecurrences(cands, confirm, { deadline: Date.now() - 1 });
    expect(late.map((x) => x.issueKey)).toEqual(['FAC-1']);
    expect(late.incomplete).toBe(true);
  });

  it('findRecurrenceCandidates reads the KVS index and applies the shared Done rule', async () => {
    for (const p of index) await indexPhoto({ projectKey: 'FAC', ...p });
    const lookup = async (k) => (k === 'FAC-3' ? jiraIssue('indeterminate') : jiraIssue('done', '2026-11-01T00:00:00Z'));
    const r = await findRecurrenceCandidates({ projectKey: 'FAC', beforeHash: H0, excludeIssueKey: 'FAC-9', reportedAt: '2026-12-01T00:00:00Z', lookup });
    // FAC-3 (fail) is dropped: Jira does not say Done.
    expect(r.map((c) => c.issueKey)).toEqual(['FAC-6', 'FAC-1', 'FAC-2']);
    expect(await findRecurrenceCandidates({ projectKey: 'FAC', beforeHash: null })).toEqual([]);
  });

  it('claimOnce is atomic: of two concurrent claims only one wins', async () => {
    expect(await Promise.all([claimOnce('recsweep:r1'), claimOnce('recsweep:r1')])).toEqual([true, false]);
    expect(await claimOnce('recsweep:r1')).toBe(false);
    expect(await claimOnce('recsweep:r2')).toBe(true);
  });
});
