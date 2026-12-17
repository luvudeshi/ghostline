// Queue producers. Payloads carry IDs only (never image bytes) — see QUEUES in contracts.js.
import { Queue } from '@forge/events';
import { QUEUES } from '../contracts.js';
import { setJob } from '../store/kvs.js';

const queues = new Map();
function queue(key) {
  if (!queues.has(key)) queues.set(key, new Queue({ key }));
  return queues.get(key);
}

export const AUDIT_BATCH_SIZE = 10;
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
 *          alignmentScore?:number, captureSource?:'camera'|'file'}} [opts]
 *        `alignmentScore` / `captureSource` describe a panel capture (ghost-overlay match 0..1).
 */
export async function enqueueVerify(issueKey, opts = {}) {
  if (!issueKey) throw new Error('enqueueVerify requires issueKey');
  const body = { issueKey, mode: opts.mode === 'audit' ? 'audit' : 'live' };
  if (opts.afterAttachmentId) body.afterAttachmentId = String(opts.afterAttachmentId);
  if (opts.auditRunId) body.auditRunId = String(opts.auditRunId);
  const score = opts.alignmentScore == null ? NaN : Number(opts.alignmentScore);
  if (Number.isFinite(score)) body.alignmentScore = Math.max(0, Math.min(1, score));
  if (opts.captureSource === 'camera' || opts.captureSource === 'file') body.captureSource = opts.captureSource;
  return pushTracked(QUEUES.VERIFY, 'verify', body, issueKey);
}

/** Split keys into audit batches of ≤10 and push them (≤50 events per push call). */
export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export async function enqueueAuditBatches(runId, keys = []) {
  if (!runId) throw new Error('enqueueAuditBatches requires runId');
  const batches = chunk([...new Set(keys)], AUDIT_BATCH_SIZE);
  const jobIds = [];
  for (const group of chunk(batches, MAX_EVENTS_PER_PUSH)) {
    const res = await queue(QUEUES.AUDIT).push(group.map((issueKeys) => ({ body: { auditRunId: runId, issueKeys } })));
    if (res?.jobId) jobIds.push(res.jobId);
  }
  return { batches: batches.length, jobIds };
}
