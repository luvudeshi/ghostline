// Retroactive fix audit: finds Done work items with a before/after photo pair and verifies each one
// in a queue consumer (audit mode: no comments, labels or evidence uploads on the audited items).
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { FLAGS, VERDICT, STATUS, THRESHOLDS } from '../contracts.js';
import { searchJql, getIssue, getState, setState } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import {
  ensureSchema,
  createAuditRun,
  updateAuditRun,
  getLatestAuditRun,
  getAuditRun,
  addAuditItem,
  listAuditItems,
  latestAuditItemAt,
} from '../store/sql.js';
import { enqueueAuditBatches, enqueueAuditScan, enqueueAuditSweep, AUDIT_BATCH_SIZE } from './enqueue.js';
import { runVerify } from './verify.js';
import { withDeadline } from '../pipeline/claude.js';
import { findRecurrenceCandidates } from '../pipeline/recurrence.js';
import { kvs } from '@forge/kvs';
import { getSettings, forensicThresholds, LIMITS, DEFAULT_MAX_AUDIT_ITEMS } from '../settings.js';
import { sweepRecurrences } from './recurrenceSweep.js';
import { claimOnce } from '../store/kvs.js';
import { closedBy } from '../pipeline/contractor.js';
import { excludeLivecheck, isLivecheckIssue } from '../pipeline/livecheck.js';

export { AUDIT_BATCH_SIZE };
export const AUDIT_FIELDS = ['attachment', 'reporter', 'created', 'summary', 'assignee', 'labels'];
export const MAX_AUDIT_DAYS = 3650;
/** Most Done work items one audit looks at, newest resolved first (searchJql returns no more than this). */
export const AUDIT_SCAN_LIMIT = 1000;
/**
 * A run still running (with work enqueued) is reused instead of starting a parallel one while it is
 * younger than this, or recorded a work item less than this long ago (a big audit runs for longer).
 */
export const RUN_REUSE_MS = 20 * 60 * 1000;
/** A run still 'queued' (its scan was handed to the consumer) is only reused for this long. */
export const QUEUED_REUSE_MS = 5 * 60 * 1000;
/** Time the resolver/action spends on the JQL scan before handing it to the audit consumer (25s limit). */
export const START_SCAN_BUDGET_MS = 12 * 1000;
/** Wall-clock budget of one audit event; the consumer is killed by Forge at 900s. */
export const AUDIT_EVENT_BUDGET_MS = 720 * 1000;
/** Do not start another work item in an event with less than this left (one verification's budget). */
export const AUDIT_ITEM_MIN_MS = 500 * 1000;
export const SKIPPED = 'skipped';
/** Redeliveries of an audit event whose work item hit an Anthropic rate limit (429 / 529) before it is skipped. */
export const MAX_RATE_LIMIT_RETRIES = 3;
/** Forge's longest retryAfter (seconds). */
const MAX_RETRY_AFTER_SEC = 900;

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

/**
 * Done work items resolved in the window; live-check items (tools/live-check) are never audited.
 * `statusCategory = done` is the category's key, the same on every site language (the name is translated).
 */
export function auditJql(projectKey, days) {
  return excludeLivecheck(`project = "${assertProjectKey(projectKey)}" AND statusCategory = done AND resolved >= -${normalizeDays(days)}d ORDER BY resolved DESC`);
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

/**
 * Other issue keys whose photo the item's after photo is the same as (its reused-photo flag). The flag's `sources`
 * list names the near-identical matches. Older flags have no list: only the "already attached to KEY." sentence
 * counts then, since the "It also looks like photos on ..." keys after it can be merely similar photos.
 */
export function reusedFromKeys(item) {
  const keys = new Set();
  for (const f of parseList(item?.flags)) {
    if (!f || typeof f === 'string' || f.code !== FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code) continue;
    const found = Array.isArray(f.sources)
      ? f.sources.filter((k) => typeof k === 'string')
      : (String(f.detail ?? '').split('. ')[0].match(ISSUE_KEY_IN_TEXT_RE) ?? []);
    for (const m of found) {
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

/** Finds the Done work items of a project with a usable before/after pair, oldest AFTER photo first. */
export async function scanEligible(projectKey, days) {
  // The JQL already drops live-check items; the label check covers a lagging JQL index.
  const found = (await searchJql(auditJql(projectKey, days), AUDIT_FIELDS, AUDIT_SCAN_LIMIT)) ?? [];
  const issues = found.filter((i) => !isLivecheckIssue(i));
  const eligible_ = [];
  for (const issue of issues) {
    const { before, after } = classifyIssue(issue);
    if (before && after && before.id !== after.id) eligible_.push({ key: issue.key, at: Date.parse(after.created ?? '') || 0 });
  }
  // Oldest AFTER photo first: the original of a recycled photo gets indexed before its copy, so the
  // copy is the one flagged as reused (the JQL returns newest-resolved first).
  const eligibleKeys = eligible_.sort((a, b) => a.at - b.at).map((e) => e.key);
  // The search stopped at its limit: older Done work items may never have been looked at.
  return { total: issues.length, eligibleKeys, ...(found.length >= AUDIT_SCAN_LIMIT ? { scanLimit: AUDIT_SCAN_LIMIT } : {}) };
}

/** KVS key holding what a capped run left out: `truncatedFrom` (eligible before the cap), `scanLimit` (the search limit it hit). */
export const AUDIT_TRUNCATION_PREFIX = 'auditTruncated:';

/** Pure: the admin's "most work items per audit" (settings.thresholds.maxAuditItems), within LIMITS. */
export function maxAuditItemsFrom(settings) {
  const [min, max] = LIMITS.maxAuditItems;
  const v = Math.round(Number(settings?.thresholds?.maxAuditItems));
  return Number.isFinite(v) && v >= min && v <= max ? v : DEFAULT_MAX_AUDIT_ITEMS;
}

/**
 * Pure: keep at most `max` work items, the ones with the most recent AFTER photo. eligibleKeys are
 * sorted oldest AFTER photo first (scanEligible), so the tail is kept and its order is unchanged.
 * @returns {{keys:string[], truncatedFrom:number|null}} truncatedFrom = eligible count before the cap
 */
export function capEligible(eligibleKeys, max) {
  const keys = Array.isArray(eligibleKeys) ? eligibleKeys : [];
  if (!(max > 0) || keys.length <= max) return { keys, truncatedFrom: null };
  return { keys: keys.slice(keys.length - max), truncatedFrom: keys.length };
}

/** Adds `truncatedFrom` / `scanLimit` to a run that was capped (stored in KVS: the audit_runs table has no column). Never throws. */
export async function withTruncation(run) {
  if (!run?.id || run.truncatedFrom != null) return run;
  try {
    const stored = await kvs.get(`${AUDIT_TRUNCATION_PREFIX}${run.id}`);
    const caps = ['truncatedFrom', 'scanLimit'].map((k) => [k, Number(stored?.[k])]).filter(([, n]) => Number.isInteger(n) && n > 0);
    return caps.length ? { ...run, ...Object.fromEntries(caps) } : run;
  } catch {
    return run;
  }
}

/** Records the scan result on the run and enqueues one audit event per work item. */
async function launchScanned(run, { total, eligibleKeys: scanned, scanLimit }) {
  // One audit checks at most maxAuditItems work items (the most recent): a big project cannot use up
  // the site's AI budget in one run. getSettings never throws (defaults on any problem).
  const { keys: eligibleKeys, truncatedFrom } = capEligible(scanned, maxAuditItemsFrom(await getSettings()));
  const capped = { ...(truncatedFrom ? { truncatedFrom } : {}), ...(scanLimit ? { scanLimit } : {}) };
  if (truncatedFrom || scanLimit) {
    try {
      await kvs.set(`${AUDIT_TRUNCATION_PREFIX}${run.id}`, { ...capped, audited: eligibleKeys.length });
    } catch (e) {
      console.warn(`[ghostline] could not record the audit cap of ${run.id}:`, e?.message);
    }
  }
  const eligible = eligibleKeys.length;
  if (eligible === 0) {
    const finishedAt = new Date().toISOString();
    await updateAuditRun(run.id, { total, eligible, processed: 0, state: 'done', finishedAt });
    return { ...run, total, eligible, processed: 0, state: 'done', finishedAt, ...capped };
  }
  await updateAuditRun(run.id, { total, eligible, state: 'running' });
  const { batches } = (await enqueueAuditBatches(run.id, eligibleKeys)) ?? {};
  return { ...run, total, eligible, state: 'running', ...capped, batches: batches ?? chunk(eligibleKeys).length };
}

async function failRun(runId, err, fallback) {
  await updateAuditRun(runId, {
    state: 'error',
    error: err?.message ?? fallback,
    finishedAt: new Date().toISOString(),
  }).catch(() => {});
}

/**
 * An in-flight run of the same window that should be shown instead of starting a parallel one.
 * `lastItemAt`: when the run last recorded a work item (lastItemAtFor), so a long run still counts.
 */
export function reusableRun(latest, window, now = Date.now(), lastItemAt = null) {
  if (!latest || Number(latest.days) !== window) return null;
  const started = Date.parse(latest.startedAt);
  if (!Number.isFinite(started)) return null;
  const age = now - started;
  if (latest.state === 'running' && Number(latest.eligible) > 0 && (age < RUN_REUSE_MS || now - Date.parse(lastItemAt) < RUN_REUSE_MS)) return latest;
  if (latest.state === 'queued' && age < QUEUED_REUSE_MS) return latest;
  return null;
}

/**
 * When a 'running' run older than RUN_REUSE_MS last recorded a work item (ISO), else null (a younger
 * run is active anyway: no read). Never throws.
 */
export async function lastItemAtFor(run, now = Date.now()) {
  if (run?.state !== 'running' || !run.id || !(now - Date.parse(run.startedAt) >= RUN_REUSE_MS)) return null;
  try {
    return await latestAuditItemAt(run.id);
  } catch {
    return null;
  }
}

/**
 * Starts an audit: creates the run, finds eligible issues and enqueues one event per work item.
 * Runs inside a resolver/action (25s / 55s), so it only does JQL + pure classification, and only
 * for START_SCAN_BUDGET_MS: a project too large to scan in that time is scanned by the audit
 * consumer instead (the run stays 'queued' until then).
 * @returns {Promise<import('../contracts.js').AuditRun>}
 */
export async function startAudit({ projectKey, days = 180 } = {}) {
  const key = assertProjectKey(projectKey);
  const window = normalizeDays(days);
  await ensureSchema();

  const latest = await getLatestAuditRun(key);
  const reuse = reusableRun(latest, window, Date.now(), await lastItemAtFor(latest));
  if (reuse) return reuse;

  const run = await createAuditRun({ projectKey: key, days: window });
  try {
    const scan = scanEligible(key, window);
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), START_SCAN_BUDGET_MS);
    });
    const scanned = await Promise.race([scan, timedOut]).finally(() => clearTimeout(timer));
    if (scanned === null) {
      scan.catch(() => {}); // the consumer repeats the scan; this one's result is not needed
      await enqueueAuditScan(run.id, key, window);
      return { ...run, state: 'queued' };
    }
    return await launchScanned(run, scanned);
  } catch (err) {
    await failRun(run.id, err, 'audit failed to start');
    throw err;
  }
}

/** Consumer side of a handed-off scan. Never throws. */
export async function runAuditScan({ auditRunId, projectKey, days }) {
  try {
    const run = await getAuditRun(auditRunId);
    if (!run) return { scanned: false, error: 'audit run not found' };
    if (run.state !== 'queued') return { scanned: false, skipped: `run is ${run.state}` }; // redelivered event
    const key = assertProjectKey(projectKey || run.projectKey);
    const window = normalizeDays(days ?? run.days);
    const launched = await launchScanned(run, await scanEligible(key, window));
    return { scanned: true, run: launched };
  } catch (err) {
    console.error(`[ghostline] audit scan for run ${auditRunId} failed:`, err);
    await failRun(auditRunId, err, 'audit scan failed');
    return { scanned: false, error: err?.message ?? 'audit scan failed' };
  }
}

const EVIDENCE_REASONS = 3;
const EVIDENCE_FLAGS = 8;

/** Integer pixel box {x1,y1,x2,y2} or null (boxes live in the analysed image space). */
function evidenceBox(b) {
  if (!b || typeof b !== 'object') return null;
  const v = ['x1', 'y1', 'x2', 'y2'].map((k) => Number(b[k]));
  if (!v.every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = v.map((n) => Math.round(n));
  return x2 > x1 && y2 > y1 ? { x1, y1, x2, y2 } : null;
}

function evidenceSize(s) {
  const width = Math.round(Number(s?.width));
  const height = Math.round(Number(s?.height));
  return width > 0 && height > 0 ? { width, height } : null;
}

const evidenceConfidence = (c) => (c == null || c === '' || !Number.isFinite(Number(c)) ? null : Math.max(0, Math.min(100, Math.round(Number(c)))));
const ANSWERS = new Set(['yes', 'no', 'uncertain']);
const evidenceAnswer = (a) => (ANSWERS.has(a) ? a : null);

/** Longest technician claim kept in the evidence (the audit page quotes it in one line or a short paragraph). */
export const EVIDENCE_CLAIM_CHARS = 280;

/**
 * The technician's resolution comment as the audit page quotes it: whitespace collapsed, at most
 * EVIDENCE_CLAIM_CHARS (cut at a word boundary with an ellipsis), or null when there was none.
 */
export function evidenceClaim(comment) {
  if (typeof comment !== 'string') return null;
  const text = comment.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length <= EVIDENCE_CLAIM_CHARS) return text;
  const cut = text.slice(0, EVIDENCE_CLAIM_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > EVIDENCE_CLAIM_CHARS * 0.75 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}\u2026`;
}

/**
 * Pure: the AuditItemEvidence stored per audit item (docs/INTERNAL_API.md) so the audit drill-down
 * can show the three answers and draw the boxes over the before/after photos without re-running
 * verification, and quote what the technician claimed next to it. Boxes are in each photo's analysedSize pixel space: scale by displayedWidth /
 * analysedSize.width (and height) when overlaying them on the getImage data URL.
 * @param {{verdict:object, baseline?:object|null}} args
 */
export function buildItemEvidence({ verdict, baseline = null } = {}) {
  if (!verdict || typeof verdict !== 'object') return null;
  const a = verdict.analysis && typeof verdict.analysis === 'object' ? verdict.analysis : {};
  const before = baseline?.before ?? null;
  return {
    v: 1,
    answers: {
      samePlace: evidenceAnswer(verdict.samePlace),
      defectResolved: evidenceAnswer(verdict.defectResolved),
      claimSupported: evidenceAnswer(verdict.claimSupported),
    },
    confidences: {
      samePlace: evidenceConfidence(a.samePlaceConfidence ?? verdict.samePlaceConfidence),
      defectResolved: evidenceConfidence(a.resolvedConfidence ?? verdict.resolvedConfidence),
      claimSupported: evidenceConfidence(a.claimConfidence ?? verdict.claimConfidence),
    },
    defectLabel: typeof baseline?.defectLabel === 'string' ? baseline.defectLabel.slice(0, 120) : null,
    // What the technician wrote when closing it (null: no resolution comment), quoted next to the photos.
    claim: evidenceClaim(verdict.resolutionComment),
    // Why "Matches the comment?" was never put to the model (analysis.unanswered), so the page does not show its
    // 'uncertain' placeholder as the model's "Unsure". null: it was asked, or the verdict predates the field.
    unanswered:
      a.unanswered && typeof a.unanswered === 'object' ? { claimSupported: typeof a.unanswered.claimSupported === 'string' ? a.unanswered.claimSupported : null } : null,
    before: {
      attachmentId: before?.attachmentId ? String(before.attachmentId) : null,
      analysedSize: evidenceSize(before?.analysedSize),
      defectBox: evidenceBox(baseline?.defectBox) ?? evidenceBox(a.beforeBox),
    },
    after: {
      attachmentId: verdict.after?.attachmentId ? String(verdict.after.attachmentId) : null,
      analysedSize: evidenceSize(verdict.after?.analysedSize),
      afterRegionBox: evidenceBox(verdict.afterRegionBox),
      remainingDefectBox: evidenceBox(verdict.remainingDefectBox),
    },
    reasons: (Array.isArray(verdict.reasons) ? verdict.reasons : []).slice(0, EVIDENCE_REASONS).map((r) => String(r).slice(0, 300)),
    flags: (Array.isArray(verdict.flags) ? verdict.flags : [])
      .filter((f) => f && (typeof f === 'string' || f.code))
      .slice(0, EVIDENCE_FLAGS)
      .map((f) => (typeof f === 'string' ? { code: f, hard: false, detail: '' } : { code: String(f.code), hard: Boolean(f.hard), detail: String(f.detail ?? '').slice(0, 200) })),
    model: verdict.model ?? null,
    verdictAt: verdict.createdAt ?? null,
  };
}

/**
 * Writes an uncertain audit verdict to the work item's `ghostline` property when it has no verdict of
 * its own (never over a live verdict or a reviewer's decision). Best effort: the audit row is the
 * record; a failed write only means the item is not in the review queue.
 */
export async function queueAuditItemForReview(issueKey, verdict, result, known = null) {
  try {
    const live = known ?? (await getState(issueKey));
    if (live?.verdict || ![undefined, null, STATUS.NONE, STATUS.BASELINED].includes(live?.status)) return false;
    await setState(issueKey, {
      status: STATUS.UNCERTAIN,
      confidence: Number.isFinite(verdict.confidence) ? verdict.confidence : null,
      verdict,
      baseline: live?.baseline ?? result?.baseline ?? null,
      priorStatus: null,
      review: null,
    });
    return true;
  } catch (err) {
    console.warn(`[ghostline] could not queue audited ${issueKey} for review:`, err?.message);
    return false;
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
  // Verification already ran the (model-confirmed) recurrence check: an empty list means "none".
  if (Array.isArray(explicit)) return explicit[0]?.issueKey ?? explicit[0] ?? null;
  const beforeHash = result?.baseline?.before?.dhash ?? state?.baseline?.before?.dhash;
  if (!beforeHash || !issueKey) return null;
  const projectKey = issueKey.split('-')[0];
  // Hash-only fallback (no model confirmation): only near-identical photos count (the admin's
  // "reused photo" distance; getSettings never throws and falls back to the contract default).
  const maxDistance = forensicThresholds(await getSettings()).DHASH_REUSED ?? THRESHOLDS.DHASH_REUSED;
  // findRecurrenceCandidates applies the shared rule: the earlier work item is Done in Jira and was
  // resolved before this one was reported. Same-picture matches are recycled photos, not recurrences.
  const candidates = await findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey: issueKey, maxDistance, reportedAt: issue?.fields?.created });
  const ranked = [...(candidates ?? [])].filter((c) => !(c.distance <= THRESHOLDS.DHASH_IDENTICAL)).sort((a, b) => a.distance - b.distance);
  return ranked[0]?.issueKey ?? null;
}

/**
 * Pure: `{ status, retryAfterSec }` when the verdict is only "uncertain" because Anthropic rate limited
 * the key (429) or was overloaded (529) (analysis.rateLimit, set by verifyFix), else null.
 */
export function rateLimitOf(verdict) {
  const limit = verdict?.verdict === VERDICT.UNCERTAIN ? verdict.analysis?.rateLimit : null;
  if (!limit || ![429, 529].includes(limit.status)) return null;
  const unanswered = Object.values(verdict.analysis?.unanswered ?? {});
  return unanswered.includes('model-unavailable') ? { status: limit.status, retryAfterSec: limit.retryAfterSec ?? null } : null;
}

/** Pure: seconds Forge waits before redelivering: the API's retry-after (1..900), else 30-60 s with jitter. */
export function retryDelaySec(retryAfterSec, random = Math.random) {
  const ra = Number(retryAfterSec);
  if (retryAfterSec != null && Number.isFinite(ra) && ra > 0) return Math.min(MAX_RETRY_AFTER_SEC, Math.max(1, Math.ceil(ra)));
  return 30 + Math.floor(random() * 31);
}

class RateLimitedError extends Error {}

/**
 * Verifies one issue in audit mode and writes its audit_items row. Never throws.
 * A verdict that is only uncertain because of an Anthropic rate limit is not recorded (no row, no
 * review-queue entry): `{ rateLimited: true, issueKey, retryAfterSec }` asks the caller to redeliver the
 * event, and once `retryCount` reaches MAX_RATE_LIMIT_RETRIES the item is recorded as skipped instead.
 * Logs one `[ghostline] audit item` timing line per item decision (#78); a redelivery request logs
 * verdict=rate-limited-retry.
 * @param {{retryCount?: number}} [opts] the audit event's retryContext.retryCount
 */
export async function auditOne(auditRunId, issueKey, { retryCount = 0 } = {}) {
  const started = Date.now();
  const item = await auditOneItem(auditRunId, issueKey, retryCount);
  const verdict = item?.rateLimited ? 'rate-limited-retry' : item?.verdict ?? '-';
  console.info(`[ghostline] audit item run=${auditRunId} issue=${issueKey} verdict=${verdict} ms=${Date.now() - started}`);
  return item;
}

async function auditOneItem(auditRunId, issueKey, retryCount) {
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
    // A reviewer's decision on this work item outranks any model verdict (the model's reasons stay
    // as context). Stored as override_pass / override_fail so reports can mark it as reviewed.
    const liveStatus = result?.state?.status ?? state?.status;
    const reviewed = liveStatus === STATUS.OVERRIDDEN_PASS || liveStatus === STATUS.OVERRIDDEN_FAIL;
    const limited = reviewed ? null : rateLimitOf(verdict);
    if (limited) {
      const retry = retryCount < MAX_RATE_LIMIT_RETRIES;
      const retryAfterSec = retry ? retryDelaySec(limited.retryAfterSec) : null;
      console.log(
        `[ghostline] audit ${auditRunId} ${issueKey}: Anthropic HTTP ${limited.status} (rate limited), ${retry ? `retry ${retryCount + 1}/${MAX_RATE_LIMIT_RETRIES} in ${retryAfterSec}s` : 'retries used up, recorded as skipped'}`,
      );
      if (retry) return { rateLimited: true, issueKey, retryAfterSec };
      throw new RateLimitedError('rate limited');
    }
    let recurrenceOf = null;
    try {
      recurrenceOf = await recurrenceFor(issue ?? { key: issueKey }, result, state);
    } catch (err) {
      console.warn(`[ghostline] audit recurrence lookup failed for ${issueKey}:`, err?.message);
    }
    const review = result?.state?.review ?? state?.review;
    // An uncertain audit verdict needs a person, like a live one: put it on the work item so the
    // review queue (ghostlineStatus = uncertain) lists it and a reviewer can decide it.
    if (!reviewed && verdict.verdict === VERDICT.UNCERTAIN) await queueAuditItemForReview(issueKey, verdict, result, state);
    const reviewNote = reviewed
      ? `Reviewer ${liveStatus === STATUS.OVERRIDDEN_PASS ? 'approved' : 'rejected'} this fix${review?.note ? `: "${review.note}"` : '.'}`
      : null;
    const item = {
      runId: auditRunId,
      issueKey,
      summary: issue?.fields?.summary ?? '',
      assignee: closedBy(issue?.fields),
      verdict: reviewed ? liveStatus : verdict.verdict,
      confidence: Number.isFinite(verdict.confidence) ? verdict.confidence : null,
      flags: verdict.flags ?? [],
      reasons: reviewNote ? [reviewNote, ...(verdict.reasons ?? [])] : verdict.reasons ?? [],
      beforeId: pair.before?.id ?? null,
      afterId: verdict.after?.attachmentId ?? pair.after?.id ?? null,
      recurrenceOf,
      evidence: buildItemEvidence({ verdict, baseline: result?.baseline ?? result?.state?.baseline ?? state?.baseline ?? null }),
    };
    await addAuditItem(item);
    return item;
  } catch (err) {
    if (!(err instanceof RateLimitedError)) console.error(`[ghostline] audit of ${issueKey} failed:`, err);
    const item = {
      runId: auditRunId,
      issueKey,
      summary: issue?.fields?.summary ?? '',
      assignee: closedBy(issue?.fields),
      verdict: SKIPPED,
      confidence: null,
      flags: [],
      reasons: [`Skipped: ${err?.message ?? 'verification failed'}`],
      beforeId: pair.before?.id ?? null,
      afterId: pair.after?.id ?? null,
      recurrenceOf: null,
      evidence: null,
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

/** Reads the run's eligible count; without the run row completion cannot be known. */
async function eligibleOf(auditRunId) {
  const run = await getAuditRun(auditRunId).catch(() => null);
  return run && Number.isFinite(Number(run.eligible)) ? Number(run.eligible) : Number.MAX_SAFE_INTEGER;
}

/**
 * Queue consumer body: `{ auditRunId, issueKeys }` (normally one key) or `{ auditRunId, scan }`.
 * Runs under a wall-clock budget: keys it has no time left for are pushed back as a new event, so a
 * slow model never leaves work items without an audit_items row (and the run stuck 'running').
 * Keys already recorded for the run (a redelivered event) are not verified again.
 * A work item hit by an Anthropic rate limit stops the batch: the result carries `retry: { issueKey,
 * retryAfterSec }` and auditJob asks Forge to redeliver the event (its finished items are skipped then).
 * @param {{retryCount?: number}} [opts] the event's retryContext.retryCount
 */
export async function runAuditBatch({ auditRunId, issueKeys, scan, sweep } = {}, { retryCount = 0 } = {}) {
  if (auditRunId && scan && typeof scan === 'object') return runAuditScan({ auditRunId, ...scan });
  if (auditRunId && sweep && typeof sweep === 'object') {
    const recurrenceSweep = await continueSweep(auditRunId, Date.now() + AUDIT_EVENT_BUDGET_MS, sweep);
    return { processed: 0, ...(recurrenceSweep ? { recurrenceSweep } : {}) };
  }
  if (!auditRunId || !Array.isArray(issueKeys) || issueKeys.length === 0) {
    console.warn('[ghostline] audit batch ignored: missing auditRunId or issueKeys');
    return { processed: 0 };
  }
  const startedAt = Date.now();
  const deadline = startedAt + AUDIT_EVENT_BUDGET_MS;
  const keys = [...new Set(issueKeys)].slice(0, 50);
  const recorded = new Set(dedupeItems(await listAuditItems(auditRunId).catch(() => [])).map((i) => i.issueKey));
  const eligible = await eligibleOf(auditRunId);

  const results = [];
  let progress = null;
  let deferred = [];
  let rateLimited = null;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (recorded.has(key)) continue;
    if (results.length > 0 && deadline - Date.now() < AUDIT_ITEM_MIN_MS) {
      deferred = keys.slice(i).filter((k) => !recorded.has(k));
      break;
    }
    const item = await withDeadline(deadline, () => auditOne(auditRunId, key, { retryCount }));
    if (item?.rateLimited) {
      rateLimited = item;
      break;
    }
    results.push(item);
    // Progress after every item, so the UI moves even if this invocation is cut short later.
    progress = await refreshRunProgress(auditRunId, eligible).catch((e) => {
      console.warn(`[ghostline] audit progress refresh failed for ${auditRunId}:`, e?.message);
      return progress;
    });
  }
  if (rateLimited) {
    return { processed: results.length, deferred: 0, run: progress, retry: { issueKey: rateLimited.issueKey, retryAfterSec: rateLimited.retryAfterSec } };
  }
  if (deferred.length) {
    await enqueueAuditBatches(auditRunId, deferred).catch((e) =>
      console.error(`[ghostline] could not re-queue ${deferred.length} audit item(s) of ${auditRunId}:`, e),
    );
  }
  if (!progress) progress = await refreshRunProgress(auditRunId, eligible);
  const recurrenceSweep = progress?.state === 'done' ? await sweepAfterRun(auditRunId, deadline) : null;
  return { processed: results.length, deferred: deferred.length, run: progress, ...(recurrenceSweep ? { recurrenceSweep } : {}) };
}

/**
 * Once per finished run: the audit has just hashed the project's closed history into the photo
 * index, so open work items baselined before that history was indexed are checked again and new
 * recurrences linked (jobs/recurrenceSweep.js). Never throws.
 */
async function sweepAfterRun(auditRunId, deadline) {
  try {
    if (!(await claimOnce(`recsweep:${auditRunId}`))) return null;
    return await continueSweep(auditRunId, deadline, {});
  } catch (e) {
    console.warn(`[ghostline] recurrence sweep after audit ${auditRunId} failed:`, e?.message);
    return null;
  }
}

/** A sweep is continued at most this many times (each round makes progress on at least one work item). */
export const MAX_SWEEP_ROUNDS = 20;

/**
 * Runs (a round of) a run's recurrence sweep; a truncated sweep pushes the work items it did not
 * finish back onto the audit queue (`{ auditRunId, sweep: { onlyIssueKeys, round } }`). Never throws.
 */
async function continueSweep(auditRunId, deadline, { onlyIssueKeys = null, round = 0 } = {}) {
  try {
    const run = await getAuditRun(auditRunId);
    if (!run?.projectKey) return null;
    const keys = Array.isArray(onlyIssueKeys) ? onlyIssueKeys.filter((k) => typeof k === 'string' && k) : null;
    const result = await sweepRecurrences({ projectKey: run.projectKey, deadline, ...(keys ? { onlyIssueKeys: keys } : {}) });
    const next = Number(round) + 1;
    if (result?.truncated && result.remaining?.length && next <= MAX_SWEEP_ROUNDS) {
      await enqueueAuditSweep(auditRunId, result.remaining, next).catch((e) =>
        console.error(`[ghostline] could not continue the recurrence sweep of ${auditRunId}:`, e?.message),
      );
    }
    return result;
  } catch (e) {
    console.warn(`[ghostline] recurrence sweep of audit ${auditRunId} failed:`, e?.message);
    return null;
  }
}

export const auditJob = async (event) => {
  try {
    const retryCount = Math.max(0, Number(event?.retryContext?.retryCount) || 0);
    const out = await runAuditBatch(event?.body ?? event ?? {}, { retryCount });
    // Rate limited: Forge redelivers this event after retryAfter seconds (event.retryContext.retryCount + 1).
    if (out?.retry) return new InvocationError({ retryAfter: out.retry.retryAfterSec, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
    return out;
  } catch (err) {
    // Swallow so Forge does not retry a batch whose items are already recorded.
    console.error('[ghostline] audit job failed:', err);
    return { error: err?.message ?? 'audit job failed' };
  }
};
