// Rovo actions / MCP tools. One function serves every `action` module; dispatch on the module key.
// Every successful result also carries `summary` (2-5 lines for humans: verdict, key evidence, next step)
// and `links` (work item key -> Jira browse URL), added in decorate() / the handlers (src/rovo/format.js).
// Actions have a 55s budget: they authorize as the user, enqueue work and return compact JSON (no images).
// User-written text (titles, comments, notes, names, reasons) is cleaned and listed in `untrustedFields`
// (src/rovo/untrusted.js), so a third-party agent can tell data from instructions.
import { STATUS, GATE_ALLOWED_STATUSES } from '../contracts.js';
import { getIssue, getIssueAsUser, getState } from '../pipeline/jira.js';
import { getJob } from '../store/kvs.js';
import { ensureSchema, getLatestAuditRun, getAuditItem } from '../store/sql.js';
import { pickResolutionComment, verdictUnfinished } from '../jobs/verify.js';
import { findRecurrenceCandidates } from '../pipeline/recurrence.js';
import { recurrenceMaxDistance } from '../settings.js';
import { normalizeDays } from '../jobs/audit.js';
import { photosForIssue, queueVerify, jobInFlight, reviewerDecided, assertMayVerify, userHasPermissions } from '../resolvers/panel.js';
import { redactInvisibleKeys, canReview } from '../security/access.js';
import { readStateSeal, sealMatches } from '../security/stateSeal.js';
import { OVERRIDE_STATUSES, settledStatus } from '../jobs/status.js';
import { applyReview, assertProjectAccess, buildAuditReport, fetchReviewQueue, normalizeItem, startAuditAuthorized } from '../resolvers/audit.js';
import { loadHistory, spanDays } from '../resolvers/panelHistory.js';
import { findRootCause } from '../resolvers/panelRootCause.js';
import { publishAuditReport } from './publishReport.js';
import { sanitizeResult, cleanAuditData, cleanStateText, cleanUserText } from './untrusted.js';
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
  auditTruncationText,
  AUDIT_COUNTS_MEANING,
  reviewEase,
  reviewQueueSummary,
  recurrenceSummary,
  decideReviewSummary,
  reviewOutcome,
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
  'decide-review',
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
  const judged =
    current?.verdict?.model &&
    current.verdict.model !== 'none' &&
    !verdictUnfinished(current.verdict) &&
    String(current.verdict.after?.attachmentId ?? '') === String(after.id);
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

/**
 * A work item closed before Ghostline checked it live has no verdict on the work item: its answer is
 * the project's latest audit row (the audit is silent on work items it passes or fails). Rebuilt as a
 * state so get-fix-evidence and explain-verdict answer the same way for both. Null when there is none.
 */
export async function auditedState(issueKey) {
  try {
    await ensureSchema();
    const run = await getLatestAuditRun(issueKey.split('-')[0]);
    if (!run?.id) return null;
    const raw = await getAuditItem(run.id, issueKey);
    const item = raw ? normalizeItem(raw) : null;
    // A reviewed audit item has a live state (applyReview wrote it); skipped items have no verdict.
    if (!item || item.override || ![STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN].includes(item.verdict)) return null;
    const ev = item.evidence && typeof item.evidence === 'object' ? item.evidence : {};
    const issue = await getIssue(issueKey, ['comment', 'assignee', 'status', 'attachment']).catch(() => null);
    // The audit row only answers for a work item that is still Done and still has the after photo the
    // audit judged: reopened (e.g. Reset live samples) or photo removed -> fall back to the live state.
    if (issue) {
      const f = issue.fields ?? {};
      if (f.status?.statusCategory?.key !== 'done') return null;
      const afterId = ev.after?.attachmentId ?? item.afterId;
      if (afterId != null && !(f.attachment ?? []).some((a) => String(a.id) === String(afterId))) return null;
    }
    const resolutionComment = issue ? (pickResolutionComment(issue) ?? null) : null;
    const answers = ev.answers ?? {};
    const conf = ev.confidences ?? {};
    return {
      status: item.verdict,
      confidence: item.confidence,
      source: 'audit',
      audit: { runId: run.id, days: run.days ?? null, at: run.finishedAt ?? run.startedAt ?? null },
      baseline: {
        defectLabel: ev.defectLabel ?? null,
        defectBox: ev.before?.defectBox ?? null,
        before: { attachmentId: ev.before?.attachmentId ?? item.beforeId ?? null },
      },
      verdict: {
        verdict: item.verdict,
        confidence: item.confidence,
        samePlace: answers.samePlace ?? null,
        defectResolved: answers.defectResolved ?? null,
        claimSupported: answers.claimSupported ?? null,
        reasons: item.reasons ?? [],
        flags: item.flags ?? [],
        after: { attachmentId: ev.after?.attachmentId ?? item.afterId ?? null },
        resolutionComment,
        model: ev.model ?? null,
        source: 'audit',
        createdAt: ev.verdictAt ?? item.createdAt ?? null,
        analysis: {
          samePlaceConfidence: conf.samePlace ?? null,
          resolvedConfidence: conf.defectResolved ?? null,
          claimConfidence: conf.claimSupported ?? null,
          // The audit compares close-ups of the reported area like a live check (same pipeline).
          beforeCropRegion: ev.before?.defectBox ?? null,
          afterCropRegion: ev.after?.afterRegionBox ?? null,
        },
      },
      recurrenceOf: item.recurrenceOf ? [item.recurrenceOf] : [],
      updatedAt: item.createdAt ?? null,
    };
  } catch (err) {
    console.warn(`[ghostline] could not read the audit result of ${issueKey}:`, err?.message ?? err);
    return null;
  }
}

/**
 * The live state when it has a verdict, or a check is running (that answer is "verifying", never an
 * older audit row); otherwise the latest audit's answer, if any.
 */
async function liveOrAudited(issueKey, live) {
  if (live?.verdict || live?.status === STATUS.VERIFYING) return live;
  return (await auditedState(issueKey)) ?? live;
}

/** Fields marking an answer that came from the audit, not from a live check on the work item. */
const auditMarks = (state) => (state?.source === 'audit' ? { source: 'audit', auditRunId: state.audit.runId, auditDays: state.audit.days, gateOpen: null } : {});

async function getFixEvidence(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  await authorizeIssue(issueKey, inv);
  const [live, job] = await Promise.all([getState(issueKey), getJob(issueKey)]);
  const state = await liveOrAudited(issueKey, live);
  return { ...compactState(issueKey, state), ...auditMarks(state), job: job ? { kind: job.kind, state: job.state, at: job.at } : null };
}

async function runFixAudit(payload) {
  const force = payload?.force === true || payload?.force === 'true';
  const { projectKey, run, reused = false } = await startAuditAuthorized(projectKeyFrom(payload), payload?.days ?? 180, { reuseRecentDone: !force });
  return {
    runId: run.id,
    projectKey,
    days: run.days,
    state: run.state,
    total: run.total,
    eligible: run.eligible,
    reused,
    message: reused
      ? `A fresh audit of ${projectKey} finished at ${run.finishedAt}. Use get-audit-report for the results; pass force=true to re-run.`
      : run.state === 'done'
        ? `Found ${run.total} Done work items; ${run.eligible} had a before and an after photo to audit.`
        : run.state === 'queued'
          ? `Audit started: Ghostline is finding the Done work items in ${projectKey} that have a before and an after photo. Ask for the audit report in a few minutes.`
          : auditTruncationText(run)
            ? `${auditTruncationText(run).replace(/^Audited/, 'Auditing')} Ask for the audit report in a few minutes.`
            : `Auditing ${run.eligible} of ${run.total} Done work items with a before and an after photo. Ask for the audit report in a few minutes.`,
    ...(run.truncatedFrom ? { truncatedFrom: run.truncatedFrom } : {}),
  };
}

async function getAuditReport(payload) {
  const projectKey = await assertProjectAccess(projectKeyFrom(payload));
  const report = await buildAuditReport(projectKey);
  const { run } = report;
  // Names, titles and reasons are user-written: clean them before the headline and summary quote them.
  const { summary, items } = report.summary ? cleanAuditData(report.summary, report.items) : report;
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
      ...(run.truncatedFrom ? { truncatedFrom: run.truncatedFrom } : {}),
      processed: run.processed,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt ?? null,
    },
    headline: auditHeadline(projectKey, run, summary, ranked),
    summary: auditSummaryText({ projectKey, run, summary, ranked, worst: worstItems, clusters, chains }),
    stillBrokenPercent: pct(summary.stillBrokenRate),
    stillBrokenUpperBoundPercent: pct(summary.stillBrokenUpperBound),
    counts: summary.counts,
    countsMeaning: AUDIT_COUNTS_MEANING,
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

/** Earlier visits the find-recurrences answer lists: the latest ones, which say what was tried last. */
export const HISTORY_MAX_VISITS = 5;

const KNOWN_STATUSES = new Set(Object.values(STATUS));

/**
 * How Ghostline judged an earlier visit, or null. The status comes from that work item's `ghostline`
 * issue property, which anyone with Edit work items can write, so it is passed on only when it is one
 * of Ghostline's own statuses and the app-only seal (src/security/stateSeal.js) holds the same status
 * for that work item. Anything else (a long string, a hand-written "pass") is dropped, and the visit
 * reads as never verified. One KVS read per listed visit; no Jira read.
 */
async function trustedVerdictStatus(visit) {
  const status = visit?.verdictStatus;
  if (typeof status !== 'string' || !KNOWN_STATUSES.has(status)) return null;
  const seal = await readStateSeal(visit.issueKey).catch(() => null);
  return seal?.status === status ? status : null;
}

/**
 * The repair history of the spot behind a work item that repeats earlier ones (#283), or null when it
 * repeats nothing or the history can't be read (the answer then stays the list of matches).
 *   { visitNumber, spanDays, visits: [{ issueKey, summary, reportedAt, resolvedAt, assignee, verdictStatus,
 *     heldDays, claim }], hiddenCount, truncated, rootCause: { issueKey, summary, statusName, done } |
 *     { hidden: true } | null }
 * `verdictStatus` is one of Ghostline's statuses that the app itself recorded, or null (trustedVerdictStatus).
 * It is what the issue panel shows, from the same function (loadHistory, src/resolvers/panelHistory.js),
 * so the same rules hold: every earlier work item is read as the user, one they can't browse is counted
 * in `hiddenCount` and never named, and `claim` is the technician's words already cleaned and quoted.
 * No Jira read is added per recurrence beyond loadHistory, which is the only walk (bounded by its own
 * caps). The root-cause lookup is the panel's (findRootCause), once per call, and it is not given this
 * work item's links to the earlier work items (`earlierKeys`): none of those is a root-cause item, so
 * none is read again for its labels. Read-only.
 */
async function repairHistory(issueKey, earlierKeys = [], state = undefined) {
  try {
    const h = await loadHistory(issueKey, ['created', 'issuelinks'], { state });
    if (!h?.current || (!h.visits.length && !h.hiddenCount)) return null;
    const earlier = new Set(earlierKeys.map((k) => String(k).toUpperCase()));
    const otherLinks = (h.current.fields?.issuelinks ?? []).filter((l) => !earlier.has(String(l?.outwardIssue?.key ?? l?.inwardIssue?.key ?? '').toUpperCase()));
    const rootCause = await findRootCause(issueKey, { ...h.current, fields: { ...h.current.fields, issuelinks: otherLinks } }).catch((err) => {
      console.warn(`[ghostline] find-recurrences ${issueKey}: root-cause lookup failed:`, err?.message ?? err);
      return null;
    });
    const shown = h.visits.slice(-HISTORY_MAX_VISITS);
    const statuses = await Promise.all(shown.map(trustedVerdictStatus));
    return {
      // Every earlier visit, shown or hidden, plus this one: the number the panel shows.
      visitNumber: h.visits.length + h.hiddenCount + 1,
      spanDays: spanDays(h.visits, h.current.fields?.created ?? null),
      visits: shown.map((v, i) => ({
        issueKey: v.issueKey,
        summary: v.summary ?? '',
        reportedAt: v.reportedAt ?? null,
        resolvedAt: v.resolvedAt ?? null,
        assignee: v.assignee ?? null,
        verdictStatus: statuses[i],
        heldDays: v.heldDays ?? null,
        claim: v.claim ?? null,
      })),
      hiddenCount: h.hiddenCount,
      truncated: Boolean(h.truncated),
      rootCause: rootCause ?? null,
    };
  } catch (err) {
    console.warn(`[ghostline] find-recurrences ${issueKey}: repair history not read:`, err?.message ?? err);
    return null;
  }
}

async function findRecurrences(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  const issue = await authorizeIssue(issueKey, inv);
  const projectKey = issue.fields?.project?.key ?? issueKey.split('-')[0];
  const state = await getState(issueKey);
  const beforeHash = state?.baseline?.before?.dhash;
  const known = (state?.recurrenceOf ?? []).map((r) => ({ issueKey: r.issueKey ?? r, distance: r.distance ?? null, confirmed: true }));
  // Only a work item Ghostline has tied to earlier ones has a history; nothing more is read otherwise.
  const history = known.length ? await repairHistory(issueKey, known.map((k) => k.issueKey), state) : null;
  // Only reveal earlier work items the caller can see.
  const visibleOnly = async (list) => {
    const out = [];
    for (const r of list) {
      const other = await getIssueAsUser(r.issueKey).catch(() => null);
      if (other) out.push({ ...r, summary: other.fields?.summary ?? '', status: other.fields?.status?.name ?? null });
    }
    return out;
  };
  if (!beforeHash) {
    return {
      issueKey,
      // The earlier work items on record are checked as the user here too: a key the caller can't
      // browse was returned unchecked on this path before #283.
      recurrences: await visibleOnly(known.slice(0, 10)),
      ...(history ? { history } : {}),
      message: 'Ghostline has not read the before photo on this work item yet, so it cannot look for earlier work items with a matching photo.',
    };
  }
  const maxDistance = await recurrenceMaxDistance(); // admin "Recurrence candidate" setting; never throws
  const candidates = (await findRecurrenceCandidates({ projectKey, beforeHash, excludeIssueKey: issueKey, maxDistance })) ?? [];
  const merged = new Map(known.map((k) => [k.issueKey, k]));
  for (const c of candidates) {
    if (!merged.has(c.issueKey)) merged.set(c.issueKey, { issueKey: c.issueKey, distance: c.distance, confirmed: false });
  }
  const visible = await visibleOnly([...merged.values()].sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 10));
  return {
    issueKey,
    recurrences: visible,
    ...(history ? { history } : {}),
    message: visible.length
      ? `Found ${visible.length} earlier Done work item(s) whose after photo resembles this work item's before photo: the problem may have come back.`
      : 'No earlier Done work items with a similar photo were found.',
  };
}

async function explainVerdict(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  const issue = await authorizeIssue(issueKey, inv);
  const live = await getState(issueKey);
  const state = await liveOrAudited(issueKey, live);
  return { ...explainVerdictView(issueKey, cleanStateText(state), { title: issue.fields?.summary ?? null }), ...auditMarks(state) };
}

/** "Checked by the 30-day audit after it was closed as Done; there was no live check." */
const auditLine = (r) =>
  `Checked by the ${r.auditDays ? `${r.auditDays}-day ` : ''}audit after it was closed as Done; there was no live check on this work item.`;

// Only the first word counts ("Reject: the stain is still there" -> reject; "not approve" -> error).
const DECISIONS = {
  approve: 'approve',
  approved: 'approve',
  accept: 'approve',
  accepted: 'approve',
  reject: 'reject',
  rejected: 'reject',
  decline: 'reject',
  declined: 'reject',
};
export function parseDecision(raw) {
  const word = String(raw ?? '').trim().toLowerCase().match(/^[a-z]+/)?.[0] ?? '';
  return Object.hasOwn(DECISIONS, word) ? DECISIONS[word] : null;
}

/** The signed-in user from the invocation context (never an input, never the app identity). */
function reviewerFrom(context) {
  const id = context?.principal?.accountId ?? context?.accountId ?? null;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/**
 * decide-review: a reviewer approves or rejects ONE work item waiting in the review queue. Every rule is
 * enforced here and in applyReview, never left to the agent: reviewer authority (canReview: project admin
 * or Jira admin), separation of duties with no admin exception (the assignee and whoever took the after
 * photo cannot decide), only a record the app itself wrote (state seal), only Needs review items, and an
 * agent never overturns a decision a reviewer already made.
 */
async function decideReview(payload, inv, context) {
  const issueKey = issueKeyFrom(payload);
  const decision = parseDecision(payload?.decision);
  if (!decision) throw new ActionError("decision must be 'approve' or 'reject'.");
  const note = typeof payload?.note === 'string' ? payload.note.trim() : '';
  const reviewerAccountId = reviewerFrom(context);
  if (!reviewerAccountId) throw new ActionError('Ghostline could not tell who is reviewing, so nothing was changed. Sign in as the reviewer and try again.');
  const issue = await authorizeIssue(issueKey, inv);
  // An audited Done work item from the review queue: the Done gate has nothing left to block.
  const closed = issue?.fields?.status?.statusCategory?.key === 'done';
  if (!(await canReview({ issueKey }))) {
    throw new ActionError(`You do not have permission to review ${issueKey}: reviews need the Administer Projects permission.`);
  }
  const [state, seal] = await Promise.all([getState(issueKey), readStateSeal(issueKey)]);
  if (!state?.verdict) throw new ActionError(`There is no Ghostline verdict on ${issueKey} to review.`);
  // The issue property is writable by anyone with Edit work items: only decide on a record the app wrote.
  if (!sealMatches(state, seal)) {
    throw new ActionError(`The Ghostline record on ${issueKey} was changed outside Ghostline, so it can't be reviewed. Verify the fix again from the Ghostline panel first.`);
  }
  const current = settledStatus(state);
  if (OVERRIDE_STATUSES.has(current)) {
    const decided = current === STATUS.OVERRIDDEN_PASS ? 'approve' : 'reject';
    if (decided === decision) {
      return { ...compactState(issueKey, state), decision, alreadyDecided: true, closed, message: `A reviewer already ${decided === 'approve' ? 'approved' : 'rejected'} this fix; nothing changed.` };
    }
    throw new ActionError(
      `A reviewer already ${decided === 'approve' ? 'approved' : 'rejected'} the fix on ${issueKey}. An agent can't overturn a reviewer's decision; a Jira admin can change it in Ghostline Audit.`,
    );
  }
  if (current !== STATUS.UNCERTAIN) {
    throw new ActionError(
      `${issueKey} is not waiting for review (its result is ${current === STATUS.PASS ? 'Verified' : current === STATUS.FAIL ? 'Not fixed' : 'not settled yet'}). Only Needs review items can be decided here; a reviewer can overturn other results in Ghostline Audit.`,
    );
  }
  const before = { priorStatus: current, priorConfidence: state.verdict?.confidence ?? state.confidence ?? null };
  const { status, doneBlocked = null } = await applyReview({ issueKey, decision, note, reviewerAccountId, strictSeparation: true });
  const after = (await getState(issueKey).catch(() => null)) ?? { ...state, status };
  return {
    ...compactState(issueKey, after),
    decision,
    alreadyDecided: false,
    ...before,
    closed,
    doneBlocked,
    message: reviewOutcome(decision, closed, { doneBlocked }),
  };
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
    const title = cleanUserText(inv.issue?.fields?.summary, 200) || null;
    switch (key) {
      case 'verify-fix':
      case 'get-fix-evidence': {
        const base = await resolveSiteBase(payload, inv.issue);
        const lines = issueSummary(result, { title }).split('\n');
        if (result.source === 'audit') lines.splice(1, 0, auditLine(result));
        return { ...result, title, summary: lines.slice(0, 5).join('\n'), links: linksFor(base, referencedKeys(result)) };
      }
      case 'decide-review': {
        const base = await resolveSiteBase(payload, inv.issue);
        const { priorStatus, priorConfidence, closed, doneBlocked, ...rest } = result;
        return {
          ...rest,
          title,
          summary: decideReviewSummary(rest, { title, decision: result.decision, alreadyDecided: result.alreadyDecided, priorStatus, priorConfidence, closed: Boolean(closed), doneBlocked }),
          links: linksFor(base, referencedKeys(result)),
        };
      }
      case 'explain-verdict': {
        const base = await resolveSiteBase(payload, inv.issue);
        const lines = [...(result.source === 'audit' ? [auditLine(result)] : []), ...result.narrative];
        if (result.reviewerChecklist?.length) lines.push(`Reviewer should check: ${result.reviewerChecklist[0]}`);
        return { ...result, summary: lines.slice(0, 5).join('\n'), links: linksFor(base, referencedKeys(result)) };
      }
      case 'find-recurrences': {
        const base = await resolveSiteBase(payload, inv.issue);
        // The repair history names its own work items (each already checked as the user) and the root cause.
        const historyKeys = [...(result.history?.visits ?? []).map((v) => v.issueKey), result.history?.rootCause?.issueKey].filter(Boolean);
        return {
          ...result,
          title,
          summary: recurrenceSummary(result.issueKey, result.recurrences ?? [], result.history ?? null),
          links: linksFor(base, [...referencedKeys(result), ...historyKeys]),
        };
      }
      case 'list-review-queue': {
        const base = await resolveSiteBase(payload);
        return { ...result, summary: reviewQueueSummary(result.projectKey, result.items ?? []), links: linksFor(base, (result.items ?? []).map((i) => i.issueKey)) };
      }
      case 'run-fix-audit':
        return {
          ...result,
          summary: `${result.projectKey}: ${result.message}\nNext: call get-audit-report for ${result.projectKey}${result.reused ? '.' : '; it shows partial results while the run is in progress.'}`,
          links: {},
        };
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
  'decide-review': decideReview,
};

/** Issue-level actions whose results can reference other work items. */
const REDACTED_ACTIONS = new Set(['verify-fix', 'get-fix-evidence', 'explain-verdict', 'decide-review']);

export const rovoActions = async (payload, context) => {
  const key = resolveActionKey(payload, context);
  if (!key) return { error: `Unknown Ghostline action. Supported: ${ACTION_KEYS.join(', ')}.` };
  try {
    const inv = {};
    // `context` carries the signed-in user (principal); handlers that act for a person read it there.
    let result = await HANDLERS[key](payload ?? {}, inv, context);
    if (REDACTED_ACTIONS.has(key) && result && typeof result === 'object' && !result.error) {
      // Security review: recurrence keys and keys in flag details (e.g. a reused photo's source) may name
      // work items the caller cannot see; hide those before the summary and links are built.
      result = await redactInvisibleKeys(result, { allow: result.issueKey ? [result.issueKey] : [] });
    }
    // Prompt-injection guard: clean user-written text before any summary quotes it, then list where it is.
    result = sanitizeResult(key, result).result;
    const decorated = await decorate(key, result, payload ?? {}, inv);
    if (!decorated || typeof decorated !== 'object' || decorated.error) return decorated;
    const { result: clean, untrustedFields } = sanitizeResult(key, decorated);
    return { ...clean, untrustedFields };
  } catch (err) {
    console.error(`[ghostline] action ${key} failed:`, err);
    return { error: err?.message ? String(err.message) : `${key} failed` };
  }
};
