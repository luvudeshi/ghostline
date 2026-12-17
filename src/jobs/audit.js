// Retroactive fix audit: finds Done work items with a before/after photo pair and verifies each one
// in a queue consumer (audit mode: no comments, labels or evidence uploads on the audited items).
import { FLAGS, VERDICT } from '../contracts.js';
import { searchJql, getIssue, getState } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import {
  ensureSchema,
  createAuditRun,
  updateAuditRun,
  getLatestAuditRun,
  getAuditRun,
  addAuditItem,
  listAuditItems,
} from '../store/sql.js';
import { enqueueAuditBatches } from './enqueue.js';
import { runVerify } from './verify.js';
import { findRecurrenceCandidates } from '../pipeline/recurrence.js';

export const AUDIT_BATCH_SIZE = 10;
export const AUDIT_FIELDS = ['attachment', 'reporter', 'created', 'summary', 'assignee'];
export const MAX_AUDIT_DAYS = 3650;
/** A run still queued/running and younger than this is reused instead of starting a parallel one. */
export const RUN_REUSE_MS = 20 * 60 * 1000;
export const SKIPPED = 'skipped';

const PROJECT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
const ISSUE_KEY_IN_TEXT_RE = /\b[A-Z][A-Z0-9_]+-\d+\b/g;

export function assertProjectKey(projectKey) {
  if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
    throw new Error('A valid Jira project key is required (e.g. FAC).');
  }
  return projectKey.toUpperCase();
}

export function normalizeDays(days) {
  const n = Math.round(Number(days ?? 180));
  if (!Number.isFinite(n) || n < 1) return 180;
  return Math.min(n, MAX_AUDIT_DAYS);
}

export function auditJql(projectKey, days) {
  return `project = "${assertProjectKey(projectKey)}" AND statusCategory = Done AND resolved >= -${normalizeDays(days)}d ORDER BY resolved DESC`;
}

export function chunk(list, size = AUDIT_BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Pairs the issue's photos the same way the live pipeline does. */
export function classifyIssue(issue) {
  return classifyPhotos({
    attachments: listImageAttachments(issue),
    reporterAccountId: issue?.fields?.reporter?.accountId ?? null,
    issueCreated: issue?.fields?.created ?? null,
  });
}

/** Flags/reasons/recurrenceOf may come back from SQL as JSON strings. */
export function parseList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : parsed == null ? [] : [parsed];
    } catch {
      return [value];
    }
  }
  return [value];
}

export function flagCodes(flags) {
  return parseList(flags)
    .map((f) => (typeof f === 'string' ? f : f?.code))
    .filter(Boolean);
}

export function hasReusedFlag(item) {
  return flagCodes(item?.flags).includes(FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code);
}

/** Issue keys an item is a recurrence of (accepts 'KEY-1', ['KEY-1'], [{issueKey}], JSON strings). */
export function recurrenceKeys(item) {
  return parseList(item?.recurrenceOf)
    .map((r) => (typeof r === 'string' ? r : r?.issueKey))
    .filter((k) => typeof k === 'string' && k.length > 0);
}

/** Other issue keys referenced by the item's reused-photo flag details. */
export function reusedFromKeys(item) {
  const keys = new Set();
  for (const f of parseList(item?.flags)) {
    if (!f || typeof f === 'string' || f.code !== FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code) continue;
    for (const m of String(f.detail ?? '').match(ISSUE_KEY_IN_TEXT_RE) ?? []) {
      if (m !== item.issueKey) keys.add(m);
    }
  }
  return [...keys];
}

/** Keeps the latest row per issue key (a retried batch can insert a key twice). */
export function dedupeItems(items) {
  const byKey = new Map();
  for (const item of items ?? []) {
    if (item?.issueKey) byKey.set(item.issueKey, item);
  }
  return [...byKey.values()];
}

/** Derives the run's progress counters from its audit_items rows (race-free across parallel batches). */
export function deriveProgress(items, eligible) {
  const unique = dedupeItems(items);
  const counts = { pass: 0, fail: 0, uncertain: 0, skipped: 0 };
  let reusedPhotos = 0;
  let recurrences = 0;
  for (const item of unique) {
    if (item.verdict === VERDICT.PASS) counts.pass++;
    else if (item.verdict === VERDICT.FAIL) counts.fail++;
    else if (item.verdict === VERDICT.UNCERTAIN) counts.uncertain++;
    else counts.skipped++;
    if (hasReusedFlag(item)) reusedPhotos++;
    if (recurrenceKeys(item).length > 0) recurrences++;
  }
  const processed = unique.length;
  const done = processed >= (eligible ?? 0);
  return {
    processed,
    counts,
    reusedPhotos,
    recurrences,
    state: done ? 'done' : 'running',
    ...(done ? { finishedAt: new Date().toISOString() } : {}),
  };
}

/**
 * Starts an audit: creates the run, finds eligible issues and enqueues batches of ≤10 keys.
 * Runs inside a resolver/action, so it only does JQL + pure classification (no image work).
 * @returns {Promise<import('../contracts.js').AuditRun>}
 */
export async function startAudit({ projectKey, days = 180 } = {}) {
  const key = assertProjectKey(projectKey);
  const window = normalizeDays(days);
  await ensureSchema();

  const latest = await getLatestAuditRun(key);
  if (latest && ['queued', 'running'].includes(latest.state) && Number(latest.days) === window) {
    const started = Date.parse(latest.startedAt);
    if (Number.isFinite(started) && Date.now() - started < RUN_REUSE_MS) return latest;
  }

  const run = await createAuditRun({ projectKey: key, days: window });
  try {
    const issues = await searchJql(auditJql(key, window), AUDIT_FIELDS, 1000);
    const eligible_ = [];
    for (const issue of issues ?? []) {
      const { before, after } = classifyIssue(issue);
      if (before && after && before.id !== after.id) eligible_.push({ key: issue.key, at: Date.parse(after.created ?? '') || 0 });
    }
    // Oldest AFTER photo first: the original of a recycled photo gets indexed before its copy, so the
    // copy is the one flagged as reused (the JQL returns newest-resolved first).
    const eligibleKeys = eligible_.sort((a, b) => a.at - b.at).map((e) => e.key);
    const total = issues?.length ?? 0;
    const eligible = eligibleKeys.length;
    if (eligible === 0) {
      const finishedAt = new Date().toISOString();
      await updateAuditRun(run.id, { total, eligible, processed: 0, state: 'done', finishedAt });
      return { ...run, total, eligible, processed: 0, state: 'done', finishedAt };
    }
    await updateAuditRun(run.id, { total, eligible, state: 'running' });
    // enqueueAuditBatches splits into events of ≤AUDIT_BATCH_SIZE keys and pushes ≤50 events per call.
    const { batches } = (await enqueueAuditBatches(run.id, eligibleKeys)) ?? {};
    return { ...run, total, eligible, state: 'running', batches: batches ?? chunk(eligibleKeys).length };
  } catch (err) {
    await updateAuditRun(run.id, {
      state: 'error',
      error: err?.message ?? 'audit failed to start',
      finishedAt: new Date().toISOString(),
    }).catch(() => {});
    throw err;
  }
}

function pickVerdict(result, state) {
  const candidates = [result?.verdict, result, state?.verdict];
  for (const c of candidates) {
    if (c && typeof c === 'object' && typeof c.verdict === 'string') return c;
  }
  return null;
}

/**
 * Earlier Done work item this one repeats: explicit recurrenceOf from the verify pipeline, else the
 * closest photo-index candidate that was resolved before this issue was created.
 */
async function recurrenceFor(issue, result, state) {
  const issueKey = issue?.key;
  const explicit = result?.recurrenceOf ?? state?.recurrenceOf;
  if (Array.isArray(explicit) && explicit.length > 0) return explicit[0]?.issueKey ?? explicit[0];
  const beforeHash = result?.baseline?.before?.dhash ?? state?.baseline?.before?.dhash;
  if (!beforeHash || !issueKey) return null;
  const projectKey = issueKey.split('-')[0];
  const candidates = await findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey: issueKey });
  const created = Date.parse(issue?.fields?.created ?? '');
  const ranked = [...(candidates ?? [])].sort((a, b) => a.distance - b.distance).slice(0, 3);
  for (const c of ranked) {
    if (!Number.isFinite(created)) return c.issueKey;
    const other = await getIssue(c.issueKey, ['resolutiondate']).catch(() => null);
    const resolved = Date.parse(other?.fields?.resolutiondate ?? '');
    if (Number.isFinite(resolved) && resolved < created) return c.issueKey;
  }
  return null;
}

/** Verifies one issue in audit mode and writes its audit_items row. Never throws. */
export async function auditOne(auditRunId, issueKey) {
  let issue = null;
  let pair = { before: null, after: null };
  try {
    issue = await getIssue(issueKey, AUDIT_FIELDS);
    if (issue) pair = classifyIssue(issue);
    const result = await runVerify({ issueKey, mode: 'audit', auditRunId });
    // ok:false means the pipeline could not judge this item (no after photo, crash): skip it rather
    // than counting a synthetic "uncertain" in the still-broken denominator.
    if (result && result.ok === false) throw new Error(result.error || result.skipped || 'verification failed');
    const state = pickVerdict(result, null) ? null : await getState(issueKey);
    const verdict = pickVerdict(result, state);
    if (!verdict) throw new Error('verification produced no verdict');
    let recurrenceOf = null;
    try {
      recurrenceOf = await recurrenceFor(issue ?? { key: issueKey }, result, state);
    } catch (err) {
      console.warn(`[ghostline] audit recurrence lookup failed for ${issueKey}:`, err?.message);
    }
    const item = {
      runId: auditRunId,
      issueKey,
      summary: issue?.fields?.summary ?? '',
      assignee: issue?.fields?.assignee?.displayName ?? 'Unassigned',
      verdict: verdict.verdict,
      confidence: Number.isFinite(verdict.confidence) ? verdict.confidence : null,
      flags: verdict.flags ?? [],
      reasons: verdict.reasons ?? [],
      beforeId: pair.before?.id ?? null,
      afterId: verdict.after?.attachmentId ?? pair.after?.id ?? null,
      recurrenceOf,
    };
    await addAuditItem(item);
    return item;
  } catch (err) {
    console.error(`[ghostline] audit of ${issueKey} failed:`, err);
    const item = {
      runId: auditRunId,
      issueKey,
      summary: issue?.fields?.summary ?? '',
      assignee: issue?.fields?.assignee?.displayName ?? 'Unassigned',
      verdict: SKIPPED,
      confidence: null,
      flags: [],
      reasons: [`Skipped: ${err?.message ?? 'verification failed'}`],
      beforeId: pair.before?.id ?? null,
      afterId: pair.after?.id ?? null,
      recurrenceOf: null,
    };
    try {
      await addAuditItem(item);
    } catch (e) {
      console.error(`[ghostline] could not record skipped audit item ${issueKey}:`, e);
    }
    return item;
  }
}

/**
 * Re-derives run progress from the items table. Write-then-recheck makes the last writer converge
 * on the complete picture even when several batches finish at the same time.
 */
export async function refreshRunProgress(auditRunId, eligible) {
  let seen = -1;
  let progress = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const items = await listAuditItems(auditRunId);
    progress = deriveProgress(items, eligible);
    if (progress.processed === seen) break;
    await updateAuditRun(auditRunId, progress);
    seen = progress.processed;
  }
  return progress;
}

/** Queue consumer body: `{ auditRunId, issueKeys }` with at most 10 keys. */
export async function runAuditBatch({ auditRunId, issueKeys } = {}) {
  if (!auditRunId || !Array.isArray(issueKeys) || issueKeys.length === 0) {
    console.warn('[ghostline] audit batch ignored: missing auditRunId or issueKeys');
    return { processed: 0 };
  }
  const keys = issueKeys.slice(0, AUDIT_BATCH_SIZE * 5);
  const results = [];
  for (const key of keys) results.push(await auditOne(auditRunId, key));
  const run = await getAuditRun(auditRunId).catch(() => null);
  // Without the run row we cannot know when it is complete; still keep counters consistent.
  const eligible = run && Number.isFinite(Number(run.eligible)) ? Number(run.eligible) : Number.MAX_SAFE_INTEGER;
  const progress = await refreshRunProgress(auditRunId, eligible);
  return { processed: results.length, run: progress };
}

export const auditJob = async (event) => {
  try {
    return await runAuditBatch(event?.body ?? event ?? {});
  } catch (err) {
    // Swallow so Forge does not retry a batch whose items are already recorded.
    console.error('[ghostline] audit job failed:', err);
    return { error: err?.message ?? 'audit job failed' };
  }
};
