// Rovo actions / MCP tools. One function serves every `action` module; dispatch on the module key.
// Every successful result also carries `summary` (2-5 lines for humans: verdict, key evidence, next step)
// and `links` (work item key -> Jira browse URL), added in decorate() / the handlers (src/rovo/format.js).
// Actions have a 55s budget: they authorize as the user, enqueue work and return compact JSON (no images).
import { STATUS, GATE_ALLOWED_STATUSES } from '../contracts.js';
import { getIssue, getIssueAsUser, getState } from '../pipeline/jira.js';
import { getJob } from '../store/kvs.js';
import { findRecurrenceCandidates } from '../pipeline/recurrence.js';
import { recurrenceMaxDistance } from '../settings.js';
import { normalizeDays } from '../jobs/audit.js';
import { photosForIssue, queueVerify, jobInFlight, reviewerDecided, assertMayVerify, userHasPermissions } from '../resolvers/panel.js';
import { redactInvisibleKeys } from '../security/access.js';
import { OVERRIDE_STATUSES } from '../jobs/status.js';
import { assertProjectAccess, buildAuditReport, fetchReviewQueue, startAuditAuthorized } from '../resolvers/audit.js';
import { publishAuditReport } from './publishReport.js';
import {
  resolveSiteBase,
  linksFor,
  issueSummary,
  rankAssignees,
  worstContractor,
  claimApplies,
  defectNotAssessed,
  worstOffenders,
  reusedPhotoClusters,
  recurrenceView,
  auditHeadline,
  auditSummaryText,
  reviewEase,
  reviewQueueSummary,
  recurrenceSummary,
  explainVerdict as explainVerdictView,
} from './format.js';

export const ACTION_KEYS = [
  'verify-fix',
  'get-fix-evidence',
  'run-fix-audit',
  'get-audit-report',
  'list-review-queue',
  'find-recurrences',
  'publish-audit-report',
  'explain-verdict',
];
export const POLL_INTERVAL_MS = 3000;
export const POLL_TIMEOUT_MS = 40000;

const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const PHOTO_FIELDS = ['summary', 'reporter', 'created', 'attachment', 'project'];

class ActionError extends Error {}

/** Statuses that hold a final answer for the AFTER photo they judged. */
const SETTLED_VERDICT_STATUSES = new Set([STATUS.PASS, STATUS.FAIL, STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves the action key from the invocation context (moduleKey), payload.context or payload.actionKey. */
export function resolveActionKey(payload, context) {
  const raw = context?.moduleKey ?? payload?.context?.moduleKey ?? payload?.actionKey ?? '';
  const key = String(raw);
  if (ACTION_KEYS.includes(key)) return key;
  // Some surfaces pass a qualified key (e.g. "<app>:verify-fix" or ".../verify-fix").
  return ACTION_KEYS.find((k) => key.endsWith(`/${k}`) || key.endsWith(`:${k}`)) ?? null;
}

function issueKeyFrom(payload) {
  const key = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) throw new ActionError('Provide a Jira work item key such as FAC-123.');
  return key;
}

function projectKeyFrom(payload, { required = true } = {}) {
  const key = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (!key) {
    if (required) throw new ActionError('Provide a Jira project key such as FAC.');
    return null;
  }
  return key;
}

/** The user must be able to see the issue; otherwise we answer as if it does not exist. */
async function authorizeIssue(issueKey, inv) {
  const issue = await getIssueAsUser(issueKey);
  if (!issue) throw new ActionError(`Work item ${issueKey} was not found or you do not have permission to see it.`);
  if (inv) inv.issue = issue;
  return issue;
}

/** Compact, model-friendly view of the Ghostline state of one issue. */
export function compactState(issueKey, state) {
  if (!state || !state.status || state.status === STATUS.NONE) {
    return { issueKey, status: STATUS.NONE, message: 'Ghostline has not read any photos on this work item yet.' };
  }
  const v = state.verdict ?? null;
  return {
    issueKey,
    status: state.status,
    gateOpen: GATE_ALLOWED_STATUSES.includes(state.status),
    verdict: v?.verdict ?? null,
    confidence: v?.confidence ?? state.confidence ?? null,
    samePlace: v?.samePlace ?? null,
    defectResolved: v?.defectResolved ?? null,
    claimSupported: v?.claimSupported ?? null,
    // False when there was no resolution comment: claimSupported is then a placeholder, not an answer.
    claimApplicable: v ? claimApplies(v) : false,
    // False when the AFTER photo was judged a different place, so the defect crops were never compared.
    defectAssessed: v ? !defectNotAssessed(v) : false,
    reasons: (v?.reasons ?? []).slice(0, 6),
    flags: (v?.flags ?? []).map((f) => ({ code: f.code, hard: Boolean(f.hard), detail: f.detail ?? '' })),
    defect: state.baseline
      ? { label: state.baseline.defectLabel ?? null, description: state.baseline.defectDescription ?? null }
      : null,
    beforeAttachmentId: state.baseline?.before?.attachmentId ?? null,
    afterAttachmentId: v?.after?.attachmentId ?? null,
    evidenceAttachmentId: v?.evidenceAttachmentId ?? null,
    resolutionComment: v?.resolutionComment ? String(v.resolutionComment).slice(0, 300) : null,
    review: state.review
      ? { decision: state.review.decision, note: state.review.note ?? '', at: state.review.at }
      : null,
    recurrenceOf: (state.recurrenceOf ?? []).map((r) => r.issueKey ?? r),
    model: v?.model ?? null,
    verifiedAt: v?.createdAt ?? null,
    updatedAt: state.updatedAt ?? null,
  };
}

function isFreshResult(state, sinceMs) {
  if (!state || state.status === STATUS.VERIFYING) return false;
  const at = Date.parse(state.verdict?.createdAt ?? state.updatedAt ?? '');
  return Number.isFinite(at) && at >= sinceMs - 1000;
}

/** Polls the issue property until a verdict newer than `sinceMs` lands, or the timeout passes. */
export async function pollForVerdict(issueKey, sinceMs, { intervalMs = POLL_INTERVAL_MS, timeoutMs = POLL_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  while (Date.now() + intervalMs <= deadline) {
    await sleep(intervalMs);
    state = await getState(issueKey);
    if (isFreshResult(state, sinceMs)) return { state, done: true };
    const job = await getJob(issueKey).catch(() => null);
    if (job?.state === 'error') return { state, done: true, jobError: job.error ?? 'verification failed' };
  }
  return { state, done: false };
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

async function verifyFix(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  await authorizeIssue(issueKey, inv);
  const [issue, current, job] = await Promise.all([getIssue(issueKey, PHOTO_FIELDS), getState(issueKey), getJob(issueKey)]);
  if (!issue) throw new ActionError(`Work item ${issueKey} was not found.`);
  const { before, after } = photosForIssue(issue);
  if (!before) {
    return { issueKey, status: current?.status ?? STATUS.NONE, message: 'No before photo is attached, so there is nothing to compare the after photo with.' };
  }
  if (!after) {
    return {
      issueKey,
      status: current?.status ?? STATUS.NONE,
      message: 'No after photo yet. The technician should capture one from the Ghostline panel on the work item.',
    };
  }
  // Already judged on this exact AFTER photo: answer from the stored result. Re-running would cost a
  // model call and, for a reviewer override, discard the human decision. `force` re-runs anyway
  // (except over a reviewer decision, which only a new AFTER photo can reopen).
  const force = payload?.force === true || String(payload?.force).toLowerCase() === 'true';
  const judged = current?.verdict?.model && current.verdict.model !== 'none' && String(current.verdict.after?.attachmentId ?? '') === String(after.id);
  if (reviewerDecided(current, after.id) || (!force && judged && SETTLED_VERDICT_STATUSES.has(current?.status))) {
    return {
      ...compactState(issueKey, current),
      pending: false,
      message: OVERRIDE_STATUSES.has(current?.status)
        ? 'A reviewer already decided on this after photo; their decision stands. A new after photo is needed to verify the fix again.'
        : 'This after photo was already checked; this is the stored result. Ask again with force=true to verify the fix again.',
    };
  }
  // Security review: running a verification changes the work item (status, labels, comment) and costs a
  // model call, so it needs Edit work items; re-judging a photo the model already judged is a reviewer's call.
  if (!(await userHasPermissions({ issueKey }, ['BROWSE_PROJECTS', 'EDIT_ISSUES']))) {
    throw new ActionError(`You do not have permission to verify ${issueKey} (Edit work items is required). Use get-fix-evidence to read the result.`);
  }
  try {
    // Re-judging an already judged photo, or a photo older than a reopen, needs a reviewer.
    await assertMayVerify(issueKey, { state: current, after, newestAfterId: after.id });
  } catch (err) {
    return { ...compactState(issueKey, current), pending: false, message: String(err?.message ?? err) };
  }
  const since = Date.now();
  const alreadyRunning = current?.status === STATUS.VERIFYING && jobInFlight(job) && job.kind === 'verify';
  if (!alreadyRunning) await queueVerify(issueKey, { afterAttachmentId: String(after.id) });
  const { state, done, jobError } = await pollForVerdict(issueKey, alreadyRunning ? 0 : since);
  if (jobError) return { ...compactState(issueKey, state), pending: false, error: `Verification failed: ${jobError}` };
  if (!done) {
    return {
      issueKey,
      status: STATUS.VERIFYING,
      pending: true,
      message: 'Verifying fix. The check is still running; ask for the result again in a minute.',
    };
  }
  return { ...compactState(issueKey, state), pending: false };
}

async function getFixEvidence(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  await authorizeIssue(issueKey, inv);
  const [state, job] = await Promise.all([getState(issueKey), getJob(issueKey)]);
  return { ...compactState(issueKey, state), job: job ? { kind: job.kind, state: job.state, at: job.at } : null };
}

async function runFixAudit(payload) {
  const { projectKey, run } = await startAuditAuthorized(projectKeyFrom(payload), payload?.days ?? 180);
  return {
    runId: run.id,
    projectKey,
    days: run.days,
    state: run.state,
    total: run.total,
    eligible: run.eligible,
    message:
      run.state === 'done'
        ? `Found ${run.total} Done work items; ${run.eligible} had a before and an after photo to audit.`
        : run.state === 'queued'
          ? `Audit started: Ghostline is finding the Done work items in ${projectKey} that have a before and an after photo. Ask for the audit report in a few minutes.`
          : `Auditing ${run.eligible} of ${run.total} Done work items with a before and an after photo. Ask for the audit report in a few minutes.`,
  };
}

async function getAuditReport(payload) {
  const projectKey = await assertProjectAccess(projectKeyFrom(payload));
  const { run, items, summary } = await buildAuditReport(projectKey);
  if (!run) {
    const message = `No audit has been run for ${projectKey} yet. Start one with run-fix-audit.`;
    return { projectKey, run: null, message, summary: `${message}\nNext: run-fix-audit with projectKey ${projectKey} (days 180 = 6 months).`, links: {} };
  }
  const pct = (x) => Math.round(x * 1000) / 10;
  const ranked = rankAssignees(summary.byAssignee);
  const worstItems = worstOffenders(summary, items, 5);
  const clusters = reusedPhotoClusters(summary, items, 5);
  const chains = recurrenceView(summary, items, 5);
  const base = await resolveSiteBase(payload);
  const keys = [...worstItems.map((w) => w.issueKey), ...clusters.flatMap((c) => c.issueKeys), ...chains.flatMap((c) => c.chain)];
  return {
    projectKey,
    run: {
      id: run.id,
      state: run.state,
      days: run.days,
      total: run.total,
      eligible: run.eligible,
      processed: run.processed,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt ?? null,
    },
    headline: auditHeadline(projectKey, run, summary, ranked),
    summary: auditSummaryText({ projectKey, run, summary, ranked, worst: worstItems, clusters, chains }),
    stillBrokenPercent: pct(summary.stillBrokenRate),
    stillBrokenUpperBoundPercent: pct(summary.stillBrokenUpperBound),
    counts: summary.counts,
    reusedPhotos: summary.reusedPhotos,
    reusedClusters: summary.reusedClusters.slice(0, 5),
    recurrences: summary.recurrences.slice(0, 10),
    byAssignee: summary.byAssignee.slice(0, 5).map(({ name, total, fail }) => ({ name, total, fail })),
    worst: summary.worst.slice(0, 5),
    // Ranked views for "who is worst" questions (real fix rate = verified fixed / audited).
    worstContractor: worstContractor(ranked),
    assigneeRanking: ranked.slice(0, 8),
    worstOffenders: worstItems,
    reusedPhotoClusters: clusters,
    recurrenceChains: chains,
    links: linksFor(base, keys),
  };
}

async function listReviewQueue(payload) {
  const projectKey = projectKeyFrom(payload, { required: false });
  // Quickest decisions first (one clear soft flag or a claim mismatch), then by recency (stable sort).
  const queue = [...(await fetchReviewQueue(projectKey))].sort((a, b) => reviewEase(a) - reviewEase(b));
  return {
    projectKey: projectKey ?? null,
    count: queue.length,
    items: queue.slice(0, 20).map((q) => ({
      issueKey: q.issueKey,
      summary: q.summary,
      confidence: q.confidence,
      defect: q.defectLabel,
      topReason: q.reasons?.[0] ?? null,
      flags: (q.flags ?? []).map((f) => f.code ?? f),
    })),
  };
}

async function findRecurrences(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  const issue = await authorizeIssue(issueKey, inv);
  const projectKey = issue.fields?.project?.key ?? issueKey.split('-')[0];
  const state = await getState(issueKey);
  const beforeHash = state?.baseline?.before?.dhash;
  const known = (state?.recurrenceOf ?? []).map((r) => ({ issueKey: r.issueKey ?? r, distance: r.distance ?? null, confirmed: true }));
  if (!beforeHash) {
    return {
      issueKey,
      recurrences: known,
      message: 'Ghostline has not read the before photo on this work item yet, so it cannot look for earlier work items with a matching photo.',
    };
  }
  const maxDistance = await recurrenceMaxDistance(); // admin "Recurrence candidate" setting; never throws
  const candidates = (await findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey: issueKey, maxDistance })) ?? [];
  const merged = new Map(known.map((k) => [k.issueKey, k]));
  for (const c of candidates) {
    if (!merged.has(c.issueKey)) merged.set(c.issueKey, { issueKey: c.issueKey, distance: c.distance, confirmed: false });
  }
  // Only reveal earlier work items the caller can see.
  const visible = [];
  for (const r of [...merged.values()].sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 10)) {
    const other = await getIssueAsUser(r.issueKey).catch(() => null);
    if (other) visible.push({ ...r, summary: other.fields?.summary ?? '', status: other.fields?.status?.name ?? null });
  }
  return {
    issueKey,
    recurrences: visible,
    message: visible.length
      ? `Found ${visible.length} earlier Done work item(s) whose after photo resembles this work item's before photo: the problem may have come back.`
      : 'No earlier Done work items with a similar photo were found.',
  };
}

async function explainVerdict(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  const issue = await authorizeIssue(issueKey, inv);
  const state = await getState(issueKey);
  return explainVerdictView(issueKey, state, { title: issue.fields?.summary ?? null });
}

/** Issue keys an issue-level result refers to (the item itself, recurrences, photo-reuse sources). */
function referencedKeys(result) {
  const keys = [result.issueKey, ...(result.recurrenceOf ?? []), ...(result.recurrences ?? []).map((r) => r.issueKey)];
  for (const f of [...(result.flags ?? []), ...(result.forensics ?? [])]) {
    const text = `${f?.detail ?? ''}`;
    for (const k of text.match(/\b[A-Z][A-Z0-9_]+-\d+\b/g) ?? []) keys.push(k);
  }
  return keys;
}

/** Adds the human `summary` and Jira `links` to a handler result. Never throws. */
async function decorate(key, result, payload, inv) {
  if (!result || typeof result !== 'object' || result.error) return result;
  try {
    const title = inv.issue?.fields?.summary ?? null;
    switch (key) {
      case 'verify-fix':
      case 'get-fix-evidence': {
        const base = await resolveSiteBase(payload, inv.issue);
        return { ...result, title, summary: issueSummary(result, { title }), links: linksFor(base, referencedKeys(result)) };
      }
      case 'explain-verdict': {
        const base = await resolveSiteBase(payload, inv.issue);
        const lines = [...result.narrative];
        if (result.reviewerChecklist?.length) lines.push(`Reviewer should check: ${result.reviewerChecklist[0]}`);
        return { ...result, summary: lines.slice(0, 5).join('\n'), links: linksFor(base, referencedKeys(result)) };
      }
      case 'find-recurrences': {
        const base = await resolveSiteBase(payload, inv.issue);
        return { ...result, title, summary: recurrenceSummary(result.issueKey, result.recurrences ?? []), links: linksFor(base, referencedKeys(result)) };
      }
      case 'list-review-queue': {
        const base = await resolveSiteBase(payload);
        return { ...result, summary: reviewQueueSummary(result.projectKey, result.items ?? []), links: linksFor(base, (result.items ?? []).map((i) => i.issueKey)) };
      }
      case 'run-fix-audit':
        return { ...result, summary: `${result.projectKey}: ${result.message}\nNext: call get-audit-report for ${result.projectKey}; it shows partial results while the run is in progress.`, links: {} };
      case 'publish-audit-report':
        return { ...result, summary: result.message, links: result.url ? { 'Confluence report': result.url } : {} };
      default:
        return result;
    }
  } catch (err) {
    console.warn(`[ghostline] action ${key}: could not add summary/links:`, err);
    return result;
  }
}

const HANDLERS = {
  'verify-fix': verifyFix,
  'get-fix-evidence': getFixEvidence,
  'run-fix-audit': runFixAudit,
  'get-audit-report': getAuditReport,
  'list-review-queue': listReviewQueue,
  'find-recurrences': findRecurrences,
  'publish-audit-report': publishAuditReport,
  'explain-verdict': explainVerdict,
};

/** Issue-level actions whose results can reference other work items. */
const REDACTED_ACTIONS = new Set(['verify-fix', 'get-fix-evidence', 'explain-verdict']);

export const rovoActions = async (payload, context) => {
  const key = resolveActionKey(payload, context);
  if (!key) return { error: `Unknown Ghostline action. Supported: ${ACTION_KEYS.join(', ')}.` };
  try {
    const inv = {};
    let result = await HANDLERS[key](payload ?? {}, inv);
    if (REDACTED_ACTIONS.has(key) && result && typeof result === 'object' && !result.error) {
      // Security review: recurrence keys and keys in flag details (e.g. a reused photo's source) may name
      // work items the caller cannot see; hide those before the summary and links are built.
      result = await redactInvisibleKeys(result, { allow: result.issueKey ? [result.issueKey] : [] });
    }
    return await decorate(key, result, payload ?? {}, inv);
  } catch (err) {
    console.error(`[ghostline] action ${key} failed:`, err);
    return { error: err?.message ? String(err.message) : `${key} failed` };
  }
};
