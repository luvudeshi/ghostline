// Queue producers. Payloads carry IDs only (never image bytes) — see QUEUES in contracts.js.
import { Queue } from '@forge/events';
import { QUEUES } from '../contracts.js';
import { setJob } from '../store/kvs.js';

const queues = new Map();
function queue(key) {
  if (!queues.has(key)) queues.set(key, new Queue({ key }));
  return queues.get(key);
}

/**
 * Work items per audit event. One full verification can take minutes (inline baseline, recurrence
 * confirmations, pair / crop / claim calls with retries), so each event carries one item and the
 * 900s consumer never runs out of time part-way through a batch.
 */
export const AUDIT_BATCH_SIZE = 1;
/** Audit events of one run processed at the same time (default; Forge variable GHOSTLINE_AUDIT_CONCURRENCY). */
export const AUDIT_CONCURRENCY = 4;
export const AUDIT_CONCURRENCY_MAX = 8;

/**
 * Audit events of one run processed at the same time: GHOSTLINE_AUDIT_CONCURRENCY (whole number,
 * clamped to 1..AUDIT_CONCURRENCY_MAX), else AUDIT_CONCURRENCY. A low-tier Anthropic key can set 1-2
 * so a first audit does not burst into rate limits.
 */
export function auditConcurrencyLimit(env = process.env) {
  const raw = env?.GHOSTLINE_AUDIT_CONCURRENCY;
  const n = typeof raw === 'string' && raw.trim() ? Math.round(Number(raw)) : NaN;
  if (!Number.isFinite(n)) return AUDIT_CONCURRENCY;
  return Math.max(1, Math.min(AUDIT_CONCURRENCY_MAX, n));
}
const MAX_EVENTS_PER_PUSH = 50; // @forge/events limit

/** Concurrency key: at most one baseline/verify job per issue runs at a time. */
export const issueConcurrency = (issueKey) => ({ key: `issue-${String(issueKey).replace(/[^A-Za-z0-9_-]/g, '_')}`, limit: 1 });

/**
 * Push with per-issue concurrency control; if the platform rejects the concurrency setting,
 * retry once without it rather than dropping the job.
 */
async function pushWithConcurrency(q, body, issueKey) {
  try {
    return await q.push({ body, concurrency: issueConcurrency(issueKey) });
  } catch (e) {
    const name = e?.name || e?.constructor?.name || '';
    if (/RateLimit|InvocationLimit|PayloadTooBig/.test(name)) throw e;
    return q.push({ body });
  }
}

/**
 * Mark the job queued *before* pushing (so a fast consumer's 'running' is never overwritten),
 * and record the failure if the push itself fails.
 */
async function pushTracked(queueKey, kind, body, issueKey) {
  await setJob(issueKey, { kind, state: 'queued' });
  try {
    const res = await pushWithConcurrency(queue(queueKey), body, issueKey);
    return { queued: true, jobId: res?.jobId ?? null };
  } catch (e) {
    await setJob(issueKey, { kind, state: 'error', error: `Could not queue ${kind} job: ${e?.message || e}` }).catch(() => {});
    throw e;
  }
}

/** Queue a baseline analysis of the issue's BEFORE photo. */
export async function enqueueBaseline(issueKey) {
  if (!issueKey) throw new Error('enqueueBaseline requires issueKey');
  return pushTracked(QUEUES.BASELINE, 'baseline', { issueKey }, issueKey);
}

/**
 * Queue a verification of the issue's AFTER photo.
 * @param {string} issueKey
 * @param {{afterAttachmentId?:string, mode?:'live'|'audit', auditRunId?:string,
 *          alignmentScore?:number, captureSource?:'camera'|'file', lock?:{token:string, at:string, until:string}}} [opts]
 *        `alignmentScore` / `captureSource` describe a panel capture (ghost-overlay match 0..1).
 *        `lock` is the verify enqueue lock taken by the caller (takeVerifyLock), released by the job.
 */
export async function enqueueVerify(issueKey, opts = {}) {
  if (!issueKey) throw new Error('enqueueVerify requires issueKey');
  const body = { issueKey, mode: opts.mode === 'audit' ? 'audit' : 'live' };
  if (opts.afterAttachmentId) body.afterAttachmentId = String(opts.afterAttachmentId);
  if (opts.auditRunId) body.auditRunId = String(opts.auditRunId);
  const score = opts.alignmentScore == null ? NaN : Number(opts.alignmentScore);
  if (Number.isFinite(score)) body.alignmentScore = Math.max(0, Math.min(1, score));
  if (opts.captureSource === 'camera' || opts.captureSource === 'file') body.captureSource = opts.captureSource;
  // The verify enqueue lock (src/store/verifyLock.js) this request holds: the consumer releases it.
  if (body.mode === 'live' && opts.lock?.token) body.lock = { token: String(opts.lock.token), at: opts.lock.at, until: opts.lock.until };
  return pushTracked(QUEUES.VERIFY, 'verify', body, issueKey);
}

/** Split a list into chunks of `size`. */
export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Concurrency key shared by every event of one audit run: a large project is audited a few work
 * items at a time instead of starting hundreds of consumers against the model API at once.
 */
export const auditConcurrency = (runId) => ({ key: `audit-${String(runId).replace(/[^A-Za-z0-9_-]/g, '_')}`, limit: auditConcurrencyLimit() });

async function pushAuditEvents(events, runId) {
  const q = queue(QUEUES.AUDIT);
  const withLimit = events.map((body) => ({ body, concurrency: auditConcurrency(runId) }));
  try {
    return await q.push(withLimit);
  } catch (e) {
    const name = e?.name || e?.constructor?.name || '';
    if (/RateLimit|InvocationLimit|PayloadTooBig/.test(name)) throw e;
    // The platform rejected the concurrency setting: push without it rather than dropping the audit.
    return q.push(events.map((body) => ({ body })));
  }
}

/**
 * Push audit work for a run: one event per AUDIT_BATCH_SIZE keys (≤50 events per push call), all
 * sharing the run's concurrency key.
 */
export async function enqueueAuditBatches(runId, keys = []) {
  if (!runId) throw new Error('enqueueAuditBatches requires runId');
  const batches = chunk([...new Set(keys)], AUDIT_BATCH_SIZE);
  const jobIds = [];
  for (const group of chunk(batches, MAX_EVENTS_PER_PUSH)) {
    const res = await pushAuditEvents(group.map((issueKeys) => ({ auditRunId: runId, issueKeys })), runId);
    if (res?.jobId) jobIds.push(res.jobId);
  }
  return { batches: batches.length, jobIds };
}

/**
 * Continue a run's post-audit recurrence sweep that ran out of time: `{ auditRunId, sweep: {
 * onlyIssueKeys, round } }` on the audit queue (work item keys only).
 */
export async function enqueueAuditSweep(runId, onlyIssueKeys = [], round = 1) {
  if (!runId || !onlyIssueKeys.length) throw new Error('enqueueAuditSweep requires runId and issue keys');
  const res = await queue(QUEUES.AUDIT).push({ body: { auditRunId: runId, sweep: { onlyIssueKeys: [...new Set(onlyIssueKeys)].slice(0, 100), round } } });
  return { jobId: res?.jobId ?? null };
}

/** Hand the JQL scan of a run to the audit consumer (used when it does not fit in a resolver). */
export async function enqueueAuditScan(runId, projectKey, days) {
  if (!runId || !projectKey) throw new Error('enqueueAuditScan requires runId and projectKey');
  const res = await queue(QUEUES.AUDIT).push({ body: { auditRunId: runId, scan: { projectKey, days } } });
  return { jobId: res?.jobId ?? null };
}
