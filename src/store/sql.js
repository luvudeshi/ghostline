// Ghostline Forge SQL store (@forge/sql, module `sql: main`, MySQL-compatible engine).
// Tables: review_decisions (calibration + few-shot exemplars), audit_runs, audit_items and
// audit_item_evidence (per-item answers + boxes for the audit drill-down; added later as its own
// table so the migration is a plain idempotent CREATE TABLE IF NOT EXISTS, never an ALTER).
// JSON-ish columns are stored as TEXT and (de)serialised here. Timestamps are ISO-8601 strings,
// which sort chronologically as text.
import { sql } from '@forge/sql';
import { THRESHOLDS, FLAGS } from '../contracts.js';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS review_decisions (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    issue_key VARCHAR(64) NOT NULL,
    project_key VARCHAR(32) NOT NULL,
    model_verdict VARCHAR(16) NOT NULL,
    model_confidence INT,
    decision VARCHAR(16) NOT NULL,
    note TEXT,
    defect_label VARCHAR(255),
    reviewer_account_id VARCHAR(128),
    decided_at VARCHAR(32) NOT NULL,
    INDEX idx_review_project_at (project_key, decided_at)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_runs (
    id VARCHAR(64) PRIMARY KEY,
    project_key VARCHAR(32) NOT NULL,
    days INT NOT NULL,
    state VARCHAR(16) NOT NULL,
    total INT NOT NULL DEFAULT 0,
    eligible INT NOT NULL DEFAULT 0,
    processed INT NOT NULL DEFAULT 0,
    counts TEXT,
    reused_photos INT NOT NULL DEFAULT 0,
    recurrences INT NOT NULL DEFAULT 0,
    started_at VARCHAR(32) NOT NULL,
    finished_at VARCHAR(32),
    error TEXT,
    INDEX idx_audit_runs_project (project_key, started_at)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_items (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    run_id VARCHAR(64) NOT NULL,
    issue_key VARCHAR(64) NOT NULL,
    summary TEXT,
    assignee VARCHAR(255),
    verdict VARCHAR(16),
    confidence INT,
    flags TEXT,
    reasons TEXT,
    before_id VARCHAR(64),
    after_id VARCHAR(64),
    recurrence_of TEXT,
    created_at VARCHAR(32) NOT NULL,
    UNIQUE KEY uq_audit_item (run_id, issue_key),
    INDEX idx_audit_items_run (run_id, id)
  )`,
  // One row per audit item (same run_id + issue_key key); evidence is the AuditItemEvidence JSON
  // (docs/INTERNAL_API.md). Rows written before this table existed simply have no evidence.
  `CREATE TABLE IF NOT EXISTS audit_item_evidence (
    run_id VARCHAR(64) NOT NULL,
    issue_key VARCHAR(64) NOT NULL,
    evidence TEXT,
    PRIMARY KEY (run_id, issue_key)
  )`,
];

const EMPTY_COUNTS = { pass: 0, fail: 0, uncertain: 0, skipped: 0 };
const DEFAULT_THRESHOLD = THRESHOLDS.PASS_MIN_CONFIDENCE;
const CALIBRATION_WINDOW = 50; // most recent decisions considered per project
const PAGE = 500;
const MAX_ITEMS = 5000;

let schemaPromise = null;

/** Idempotent schema creation, memoised per invocation (module instance). */
export function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      for (const ddl of SCHEMA) await sql.executeDDL(ddl);
    })().catch((e) => {
      schemaPromise = null; // allow a retry on the next call
      throw e;
    });
  }
  return schemaPromise;
}

/** Test hook: forget the memoised schema promise. */
export function _resetSchemaMemo() {
  schemaPromise = null;
}

async function run(query, params = []) {
  await ensureSchema();
  const stmt = sql.prepare(query);
  const res = params.length ? await stmt.bindParams(...params).execute() : await stmt.execute();
  return res?.rows ?? [];
}

const parseJson = (s, fallback) => {
  if (s == null || s === '') return fallback;
  if (typeof s !== 'string') return s;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};
const toInt = (n, d = 0) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : d);
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------------------------
// Review decisions + calibration
// ---------------------------------------------------------------------------------------------

const REVIEW_COLUMNS = `issue_key AS issueKey, project_key AS projectKey, model_verdict AS modelVerdict,
  model_confidence AS modelConfidence, decision, note, defect_label AS defectLabel,
  reviewer_account_id AS reviewerAccountId, decided_at AS \`at\``;

/**
 * Store a reviewer decision: ONE row per work item, the latest decision wins. Repeated reviews of
 * the same item replace its row instead of adding rows, so nobody can stack calibration (and the
 * few-shot exemplars) by re-submitting. @param {import('../contracts.js').ReviewDecision} d
 */
export async function recordReview(d) {
  if (!d?.issueKey || !d?.decision) throw new Error('recordReview requires issueKey and decision');
  const projectKey = d.projectKey || String(d.issueKey).split('-')[0];
  await run('DELETE FROM review_decisions WHERE issue_key = ?', [d.issueKey]);
  await run(
    `INSERT INTO review_decisions
      (issue_key, project_key, model_verdict, model_confidence, decision, note, defect_label, reviewer_account_id, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      d.issueKey,
      projectKey,
      d.modelVerdict || 'uncertain',
      d.modelConfidence == null ? null : toInt(d.modelConfidence),
      d.decision,
      d.note || '',
      (d.defectLabel || '').slice(0, 255),
      d.reviewerAccountId || null,
      d.at || nowIso(),
    ],
  );
  return { ...d, projectKey, at: d.at || nowIso() };
}

/** Most recent reviewer decisions for a project (newest first). */
export async function recentReviews(projectKey, n = 6) {
  const limit = Math.max(1, Math.min(toInt(n, 6), 200));
  const rows = await run(
    `SELECT ${REVIEW_COLUMNS} FROM review_decisions WHERE project_key = ? ORDER BY decided_at DESC, id DESC LIMIT ${limit}`,
    [projectKey],
  );
  return rows.map((r) => ({ ...r, modelConfidence: r.modelConfidence == null ? null : Number(r.modelConfidence) }));
}

/**
 * Reviewer account IDs stored in review_decisions with the latest decision time of each, for the
 * personal-data report (src/privacy/personalData.js). Keyset-paginated by id.
 * @returns {Promise<Map<string, string>>} accountId -> latest decided_at (ISO)
 */
export async function listReviewerAccounts() {
  const out = new Map();
  let lastId = 0;
  for (let pages = 0; pages * PAGE < MAX_ITEMS * 4; pages++) {
    const rows = await run(
      `SELECT id, reviewer_account_id AS accountId, decided_at AS \`at\` FROM review_decisions
       WHERE reviewer_account_id IS NOT NULL AND id > ? ORDER BY id ASC LIMIT ${PAGE}`,
      [lastId],
    );
    for (const r of rows) {
      if (!r.accountId) continue;
      const prev = out.get(r.accountId);
      if (!prev || String(r.at) > prev) out.set(r.accountId, String(r.at));
    }
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  return out;
}

/** Erase a (closed) Atlassian account from review_decisions: the decision and note stay, who made it goes. */
export async function eraseReviewerAccount(accountId) {
  if (!accountId) return 0;
  await ensureSchema();
  const res = await sql.prepare('UPDATE review_decisions SET reviewer_account_id = ? WHERE reviewer_account_id = ?').bindParams(null, accountId).execute();
  // Forge SQL answers DML with rows = { affectedRows, ... } (UpdateQueryResponse).
  return Number(res?.rows?.affectedRows ?? res?.affectedRows ?? 0) || 0;
}

/** Forget every stored row of one (deleted) work item: its calibration decision and its audit rows. */
export async function deleteIssueRows(issueKey) {
  if (!issueKey) return { runs: [] };
  const items = await run('SELECT run_id AS runId, flags FROM audit_items WHERE issue_key = ?', [issueKey]);
  const runs = [...new Set(items.map((r) => r.runId))];
  await run('DELETE FROM review_decisions WHERE issue_key = ?', [issueKey]);
  await run('DELETE FROM audit_item_evidence WHERE issue_key = ?', [issueKey]);
  await run('DELETE FROM audit_items WHERE issue_key = ?', [issueKey]);
  // The runs' totals are derived from their rows: recount so the report still adds up. The item also
  // leaves the run's scope (total / eligible), or a run still in progress would wait for it forever
  // (done = processed >= eligible) and a finished one would show "9 of 10".
  for (const id of runs) {
    try {
      const r = await getAuditRun(id);
      if (r) {
        const reused = items.some((i) => i.runId === id && String(i.flags ?? '').includes(`"${FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code}"`));
        await updateAuditRun(id, {
          total: Math.max(0, toInt(r.total) - 1),
          eligible: Math.max(0, toInt(r.eligible) - 1),
          ...(reused ? { reusedPhotos: Math.max(0, toInt(r.reusedPhotos) - 1) } : {}),
        });
      }
      await recountAuditRun(id);
    } catch (e) {
      console.warn(`[ghostline] could not recount audit run ${id}: ${e?.message ?? e}`);
    }
  }
  return { runs };
}

/**
 * Does a reviewer decision agree with the model's PASS / FAIL call? Approving a model PASS or
 * rejecting a model FAIL is agreement. Decisions on an UNCERTAIN verdict are neither: the model made
 * no call, so they are scored by direction instead (see computeCalibration).
 */
export function isAgreement({ modelVerdict, decision }) {
  return (decision === 'approve' && modelVerdict === 'pass') || (decision === 'reject' && modelVerdict === 'fail');
}

/** Minimum decisions of a kind before that kind moves the threshold. */
export const CALIBRATION_MIN_DECISIONS = 3;

/**
 * Pure calibration rule. Two signals, each used once it has ≥3 decisions:
 *   - agreement on the model's own PASS / FAIL calls: below 80% the bar rises, above it relaxes
 *     (± (0.8 - agreementRate) * 50);
 *   - reviews of UNCERTAIN verdicts (the review queue): approving them means the model was too
 *     cautious, rejecting them means the caution was right (± (0.5 - approvedShare) * 20).
 *   threshold = clamp(70 + both terms, 55, 90); fewer than 3 decisions in total -> 70.
 * `agreementRate` is null until the model has made a PASS / FAIL call a reviewer looked at.
 */
export function computeCalibration(decisions = []) {
  const all = Array.isArray(decisions) ? decisions : [];
  const total = all.length;
  const called = all.filter((d) => d.modelVerdict === 'pass' || d.modelVerdict === 'fail');
  const unsure = all.filter((d) => d.modelVerdict !== 'pass' && d.modelVerdict !== 'fail');
  const uncertainApproved = unsure.filter((d) => d.decision === 'approve').length;
  const agreementRate = called.length ? Math.round((called.filter(isAgreement).length / called.length) * 1000) / 1000 : null;
  const base = { agreementRate, total, decided: called.length, uncertainReviewed: unsure.length, uncertainApproved };
  if (total < CALIBRATION_MIN_DECISIONS) return { threshold: DEFAULT_THRESHOLD, ...base };
  let raw = DEFAULT_THRESHOLD;
  if (called.length >= CALIBRATION_MIN_DECISIONS) raw += (0.8 - agreementRate) * 50;
  if (unsure.length >= CALIBRATION_MIN_DECISIONS) raw += (0.5 - uncertainApproved / unsure.length) * 20;
  const threshold = Math.round(Math.min(90, Math.max(55, raw)));
  return { threshold, ...base };
}

/** Per-project calibration from the most recent reviewer decisions. */
export async function calibration(projectKey) {
  const rows = await run(
    `SELECT model_verdict AS modelVerdict, decision FROM review_decisions
     WHERE project_key = ? ORDER BY decided_at DESC, id DESC LIMIT ${CALIBRATION_WINDOW}`,
    [projectKey],
  );
  return computeCalibration(rows);
}

// ---------------------------------------------------------------------------------------------
// Audit runs
// ---------------------------------------------------------------------------------------------

const RUN_COLUMNS = `id, project_key AS projectKey, days, state, total, eligible, processed, counts,
  reused_photos AS reusedPhotos, recurrences, started_at AS startedAt, finished_at AS finishedAt, error`;

/** Map of AuditRun fields -> column + serialiser, used by updateAuditRun. */
const RUN_PATCHABLE = {
  state: ['state', (v) => String(v)],
  total: ['total', toInt],
  eligible: ['eligible', toInt],
  processed: ['processed', toInt],
  counts: ['counts', (v) => JSON.stringify({ ...EMPTY_COUNTS, ...(v || {}) })],
  reusedPhotos: ['reused_photos', toInt],
  recurrences: ['recurrences', toInt],
  finishedAt: ['finished_at', (v) => (v == null ? null : String(v))],
  error: ['error', (v) => (v == null ? null : String(v).slice(0, 2000))],
  days: ['days', toInt],
};

export function rowToRun(r) {
  if (!r) return null;
  return {
    id: r.id,
    projectKey: r.projectKey,
    days: toInt(r.days),
    state: r.state,
    total: toInt(r.total),
    eligible: toInt(r.eligible),
    processed: toInt(r.processed),
    counts: { ...EMPTY_COUNTS, ...parseJson(r.counts, {}) },
    reusedPhotos: toInt(r.reusedPhotos),
    recurrences: toInt(r.recurrences),
    startedAt: r.startedAt,
    finishedAt: r.finishedAt ?? null,
    ...(r.error ? { error: r.error } : {}),
  };
}

/**
 * Build the UPDATE statement for a patch (pure; exported for tests).
 * @returns {{query:string, params:any[]}|null} null when the patch has no known fields
 */
export function buildRunUpdate(id, patch = {}) {
  const sets = [];
  const params = [];
  for (const [field, value] of Object.entries(patch)) {
    const spec = RUN_PATCHABLE[field];
    if (!spec || value === undefined) continue;
    sets.push(`${spec[0]} = ?`);
    params.push(spec[1](value));
  }
  if (!sets.length) return null;
  params.push(id);
  return { query: `UPDATE audit_runs SET ${sets.join(', ')} WHERE id = ?`, params };
}

function newRunId(projectKey) {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${projectKey}-${Date.now().toString(36)}-${rand}`;
}

/** Create a queued audit run. @returns {Promise<import('../contracts.js').AuditRun>} */
export async function createAuditRun({ projectKey, days = 180 }) {
  if (!projectKey) throw new Error('createAuditRun requires projectKey');
  const run_ = {
    id: newRunId(projectKey),
    projectKey,
    days: toInt(days, 180),
    state: 'queued',
    total: 0,
    eligible: 0,
    processed: 0,
    counts: { ...EMPTY_COUNTS },
    reusedPhotos: 0,
    recurrences: 0,
    startedAt: nowIso(),
    finishedAt: null,
  };
  await run(
    `INSERT INTO audit_runs (id, project_key, days, state, total, eligible, processed, counts, reused_photos, recurrences, started_at, finished_at)
     VALUES (?, ?, ?, ?, 0, 0, 0, ?, 0, 0, ?, NULL)`,
    [run_.id, projectKey, run_.days, run_.state, JSON.stringify(run_.counts), run_.startedAt],
  );
  return run_;
}

export async function getAuditRun(id) {
  const rows = await run(`SELECT ${RUN_COLUMNS} FROM audit_runs WHERE id = ? LIMIT 1`, [id]);
  return rowToRun(rows[0]);
}

/** Patch an audit run; returns the updated run. */
export async function updateAuditRun(id, patch) {
  const stmt = buildRunUpdate(id, patch);
  if (stmt) await run(stmt.query, stmt.params);
  return getAuditRun(id);
}

/** Newest audit run of a project, whatever its state; `{ state: 'done' }` = the newest finished one. */
export async function getLatestAuditRun(projectKey, { state = null } = {}) {
  const rows = state
    ? await run(`SELECT ${RUN_COLUMNS} FROM audit_runs WHERE project_key = ? AND state = ? ORDER BY started_at DESC LIMIT 1`, [projectKey, state])
    : await run(`SELECT ${RUN_COLUMNS} FROM audit_runs WHERE project_key = ? ORDER BY started_at DESC LIMIT 1`, [projectKey]);
  return rowToRun(rows[0]);
}

/**
 * Recompute processed/counts/recurrences of a run from its audit_items rows. Safe under concurrent
 * batches (each call derives the totals from the source rows instead of incrementing).
 */
export async function recountAuditRun(id) {
  const rows = await run(
    `SELECT verdict, COUNT(*) AS n, SUM(CASE WHEN recurrence_of IS NOT NULL AND recurrence_of <> '[]' AND recurrence_of <> '' THEN 1 ELSE 0 END) AS rec
     FROM audit_items WHERE run_id = ? GROUP BY verdict`,
    [id],
  );
  const counts = { ...EMPTY_COUNTS };
  let processed = 0;
  let recurrences = 0;
  for (const r of rows) {
    const n = toInt(r.n);
    processed += n;
    recurrences += toInt(r.rec);
    const { verdict } = itemVerdict(r.verdict);
    const key = verdict && counts[verdict] !== undefined ? verdict : 'skipped';
    counts[key] += n;
  }
  return updateAuditRun(id, { processed, counts, recurrences });
}

// ---------------------------------------------------------------------------------------------
// Audit items
// ---------------------------------------------------------------------------------------------

const ITEM_COLUMNS = `id, run_id AS runId, issue_key AS issueKey, summary, assignee, verdict, confidence, flags, reasons,
  before_id AS beforeId, after_id AS afterId, recurrence_of AS recurrenceOf, created_at AS createdAt`;
/** Upper bound of the stored evidence JSON (TEXT holds 64 KB; real rows are ~1 KB). */
const MAX_EVIDENCE_CHARS = 16 * 1024;

/**
 * Audit items store a reviewer's decision as override_pass / override_fail. Readers get the
 * pass/fail it amounts to in `verdict` (so every count treats it as decided) plus `override: true`.
 */
export function itemVerdict(raw) {
  if (raw === 'override_pass') return { verdict: 'pass', override: true };
  if (raw === 'override_fail') return { verdict: 'fail', override: true };
  return { verdict: raw || null, override: false };
}

export function rowToItem(r) {
  return {
    runId: r.runId,
    issueKey: r.issueKey,
    summary: r.summary || '',
    assignee: r.assignee || null,
    ...itemVerdict(r.verdict),
    confidence: r.confidence == null ? null : Number(r.confidence),
    flags: parseJson(r.flags, []),
    reasons: parseJson(r.reasons, []),
    beforeId: r.beforeId || null,
    afterId: r.afterId || null,
    recurrenceOf: parseJson(r.recurrenceOf, null),
    createdAt: r.createdAt,
    evidence: parseJson(r.evidence, null),
  };
}

/** Upsert one audit item (re-running a batch for the same issue overwrites, never duplicates). */
export async function addAuditItem({ runId, issueKey, summary, assignee, verdict, confidence, flags, reasons, beforeId, afterId, recurrenceOf, evidence }) {
  if (!runId || !issueKey) throw new Error('addAuditItem requires runId and issueKey');
  const rec = recurrenceOf == null || (Array.isArray(recurrenceOf) && recurrenceOf.length === 0) ? null : JSON.stringify(recurrenceOf);
  await run(
    `INSERT INTO audit_items (run_id, issue_key, summary, assignee, verdict, confidence, flags, reasons, before_id, after_id, recurrence_of, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE summary = VALUES(summary), assignee = VALUES(assignee), verdict = VALUES(verdict),
       confidence = VALUES(confidence), flags = VALUES(flags), reasons = VALUES(reasons), before_id = VALUES(before_id),
       after_id = VALUES(after_id), recurrence_of = VALUES(recurrence_of)`,
    [
      runId,
      issueKey,
      summary || '',
      assignee ? String(assignee).slice(0, 255) : null,
      verdict || null,
      confidence == null ? null : toInt(confidence),
      JSON.stringify(flags || []),
      JSON.stringify(reasons || []),
      beforeId == null ? null : String(beforeId),
      afterId == null ? null : String(afterId),
      rec,
      nowIso(),
    ],
  );
  // `evidence` omitted -> leave any stored evidence alone; null -> clear it (e.g. a re-run skipped the item).
  if (evidence !== undefined) await setAuditItemEvidence(runId, issueKey, evidence);
}

/**
 * Records a reviewer's decision on an audit item: `verdict` is the raw override_pass / override_fail
 * (readers see pass/fail + override: true) and `reasons` replaces the stored list.
 */
export async function setAuditItemReview(runId, issueKey, verdict, reasons) {
  if (!runId || !issueKey) throw new Error('setAuditItemReview requires runId and issueKey');
  await run(`UPDATE audit_items SET verdict = ?, reasons = ? WHERE run_id = ? AND issue_key = ?`, [
    verdict,
    JSON.stringify(reasons || []),
    runId,
    issueKey,
  ]);
}

/** Upsert the AuditItemEvidence of one audit item (null clears it). */
export async function setAuditItemEvidence(runId, issueKey, evidence) {
  if (!runId || !issueKey) throw new Error('setAuditItemEvidence requires runId and issueKey');
  let json = evidence == null ? null : JSON.stringify(evidence);
  if (json && json.length > MAX_EVIDENCE_CHARS) {
    // Shrunk fallback: one reason, no flags, no claim (a missing `claim` reads as "not recorded", like older rows).
    const { claim: _claim, ...rest } = evidence;
    json = JSON.stringify({ ...rest, reasons: (evidence.reasons || []).slice(0, 1), flags: [] });
  }
  if (json && json.length > MAX_EVIDENCE_CHARS) json = null; // pathological: never store a truncated (invalid) JSON
  await run(
    `INSERT INTO audit_item_evidence (run_id, issue_key, evidence) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE evidence = VALUES(evidence)`,
    [runId, issueKey, json],
  );
}

/** created_at of the run's newest audit_items row (when it last recorded a work item), or null. */
export async function latestAuditItemAt(runId) {
  const rows = await run(`SELECT created_at AS createdAt FROM audit_items WHERE run_id = ? ORDER BY id DESC LIMIT 1`, [runId]);
  return rows[0]?.createdAt ?? null;
}

/** One audit item of a run (with its evidence), or null. */
export async function getAuditItem(runId, issueKey) {
  const rows = await run(`SELECT ${ITEM_COLUMNS} FROM audit_items WHERE run_id = ? AND issue_key = ? LIMIT 1`, [runId, issueKey]);
  if (!rows[0]) return null;
  const ev = await run(`SELECT evidence FROM audit_item_evidence WHERE run_id = ? AND issue_key = ? LIMIT 1`, [runId, issueKey]);
  return rowToItem({ ...rows[0], evidence: ev[0]?.evidence ?? null });
}

/**
 * issueKey -> AuditItemEvidence for a run (keyset-paginated by issue_key). Kept as a separate
 * query instead of a JOIN so audit_items reads are unchanged for rows without evidence.
 */
export async function listAuditEvidence(runId) {
  const out = new Map();
  let lastKey = '';
  for (let pages = 0; pages * PAGE < MAX_ITEMS; pages++) {
    const rows = await run(
      `SELECT issue_key AS issueKey, evidence FROM audit_item_evidence WHERE run_id = ? AND issue_key > ? ORDER BY issue_key ASC LIMIT ${PAGE}`,
      [runId, lastKey],
    );
    for (const r of rows) {
      const ev = parseJson(r.evidence, null);
      if (ev) out.set(r.issueKey, ev);
    }
    if (rows.length < PAGE) break;
    lastKey = rows[rows.length - 1].issueKey;
  }
  return out;
}

/** All items of a run, read in keyset-paginated pages to stay under the 5s SELECT limit. */
export async function listAuditItems(runId) {
  const out = [];
  let lastId = 0;
  while (out.length < MAX_ITEMS) {
    const rows = await run(
      `SELECT ${ITEM_COLUMNS} FROM audit_items WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ${PAGE}`,
      [runId, lastId],
    );
    for (const r of rows) out.push(rowToItem(r));
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  if (out.length) {
    // Evidence is optional detail for the drill-down: never let it break the report.
    const evidence = await listAuditEvidence(runId).catch((e) => {
      console.warn('[ghostline] could not read audit evidence:', e?.message ?? e);
      return new Map();
    });
    for (const item of out) item.evidence = evidence.get(item.issueKey) ?? null;
  }
  return out;
}
