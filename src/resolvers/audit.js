// Audit page resolver (global page): retroactive audit, human review queue and calibration.
import ResolverModule from '@forge/resolver';
import api, { route } from '@forge/api';
import { STATUS, VERDICT, THRESHOLDS } from '../contracts.js';
import { searchJql, getIssue, getState, setState, addLabels, removeLabels, adfText } from '../pipeline/jira.js';
import { addTeamComment } from '../pipeline/teamComment.js';
import {
  ensureSchema,
  recordReview,
  recentReviews,
  calibration,
  getLatestAuditRun,
  getAuditRun,
  listAuditItems,
  getAuditItem,
  setAuditItemReview,
  recountAuditRun,
} from '../store/sql.js';
import { updateIssuePhotoStatus, getJob, listRecurrenceLinks } from '../store/kvs.js';
import { isStaleVerifying, settledStatus, OVERRIDE_STATUSES, verdictNeverJudged } from '../jobs/status.js';
import { createAccessCache, userPermissions, isJiraAdmin, canBrowseIssue, canReview, visibleIssueKeys, redactInvisibleKeys, REVIEWER_PERMISSION } from '../security/access.js';
import { publishEvidence } from '../graph/publish.js';
import { certaintyText } from '../pipeline/verdict.js';
import { handleGetGraphStatus, handlePublishEvidenceToGraph } from '../graph/backfill.js';
import {
  startAudit,
  RUN_REUSE_MS,
  QUEUED_REUSE_MS,
  assertProjectKey,
  normalizeDays,
  dedupeItems,
  parseList,
  flagCodes,
  hasReusedFlag,
  reusedFromKeys,
  recurrenceKeys,
  withTruncation,
  lastItemAtFor,
  deriveProgress,
} from '../jobs/audit.js';
import { safe, UserError, userHasPermissions, loadImageDataUrl } from './panel.js';
import { effectiveCalibration, decisionsSince } from '../settingsCalibration.js';
import { SAMPLE_RESOLVERS } from './sampleData.js';
import { registerConfluence } from './confluence.js';
import { excludeLivecheck, isLivecheckIssue } from '../pipeline/livecheck.js';
import { readGate, gateOffReason } from '../jobs/effects.js';
import { readStateSeal, reviewSealMatches } from '../security/stateSeal.js';
import { sealUnderPreviousKeys } from '../validator/doneGate.js';
import { RECORD, moveLookups, recordMarks, recordProblem } from '../rovo/trust.js';
import { wasCapturedBy } from '../security/capturer.js';

export const REVIEW_QUEUE_LIMIT = 50;
export const REVIEW_LABEL = 'ghostline-review';
export const FAIL_LABEL = 'ghostline-fail';
const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const MAX_NOTE = 1000;

const round = (x, digits = 4) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function assertProjectAccess(projectKey) {
  const key = assertProjectKey(projectKey);
  if (!(await userHasPermissions({ projectKey: key }, ['BROWSE_PROJECTS']))) {
    throw new UserError(`Project ${key} wasn't found, or you don't have access to it.`);
  }
  return key;
}

// ---------------------------------------------------------------------------------------------
// Report aggregation (pure)
// ---------------------------------------------------------------------------------------------

/** Groups issues whose after photos were reused from each other into connected clusters. */
export function reusedClusters(items) {
  const parent = new Map();
  const find = (k) => {
    if (!parent.has(k)) parent.set(k, k);
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = k;
    while (parent.get(cur) !== root) {
      const nxt = parent.get(cur);
      parent.set(cur, root);
      cur = nxt;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const item of items) {
    if (!hasReusedFlag(item)) continue;
    find(item.issueKey);
    for (const other of reusedFromKeys(item)) union(item.issueKey, other);
  }
  const groups = new Map();
  for (const key of parent.keys()) {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(key);
  }
  return [...groups.values()]
    .map((g) => g.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })))
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0], 'en', { numeric: true }));
}

/** Normalizes an audit_items row for the UI (JSON columns → arrays). */
export function normalizeItem(item) {
  const flags = parseList(item.flags).map((f) => (typeof f === 'string' ? { code: f, hard: false, detail: '' } : f));
  return {
    ...item,
    confidence: item.confidence == null ? null : Number(item.confidence),
    flags,
    reasons: parseList(item.reasons).map(String),
    recurrenceOf: recurrenceKeys(item)[0] ?? null,
    // The technician's resolution comment (AuditItemEvidence.claim); null for rows written before it was stored.
    claim: typeof item.evidence?.claim === 'string' && item.evidence.claim ? item.evidence.claim : null,
  };
}

/**
 * Aggregates audit items into the headline numbers.
 * stillBrokenRate = fail / (pass + fail + uncertain); stillBrokenUpperBound also counts uncertain.
 */
export function summarizeAudit(items) {
  const unique = dedupeItems(items);
  const counts = { pass: 0, fail: 0, uncertain: 0, skipped: 0 };
  const assignees = new Map();
  for (const item of unique) {
    const v = item.verdict;
    const judged = v === VERDICT.PASS || v === VERDICT.FAIL || v === VERDICT.UNCERTAIN;
    counts[judged ? v : 'skipped']++;
    if (!judged) continue;
    const name = item.assignee || 'Unassigned';
    const row = assignees.get(name) ?? { name, total: 0, fail: 0, uncertain: 0 };
    row.total++;
    if (v === VERDICT.FAIL) row.fail++;
    if (v === VERDICT.UNCERTAIN) row.uncertain++;
    assignees.set(name, row);
  }
  const judgedTotal = counts.pass + counts.fail + counts.uncertain;
  const byAssignee = [...assignees.values()]
    .map((r) => ({ ...r, failRate: r.total ? round(r.fail / r.total) : 0 }))
    .sort((a, b) => b.fail - a.fail || b.failRate - a.failRate || b.total - a.total || a.name.localeCompare(b.name));
  const recurrences = unique
    .map((item) => ({ issueKey: item.issueKey, of: recurrenceKeys(item)[0] }))
    .filter((r) => r.of);
  const flagCounts = {};
  for (const item of unique) for (const code of flagCodes(item.flags)) flagCounts[code] = (flagCounts[code] ?? 0) + 1;
  const worst = unique
    .filter((i) => i.verdict === VERDICT.FAIL)
    .sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0))
    .slice(0, 10)
    .map((i) => ({
      issueKey: i.issueKey,
      summary: i.summary,
      assignee: i.assignee,
      confidence: i.confidence == null ? null : Number(i.confidence),
      reason: parseList(i.reasons)[0] ?? null,
    }));
  return {
    counts,
    judged: judgedTotal,
    stillBrokenRate: judgedTotal ? round(counts.fail / judgedTotal) : 0,
    stillBrokenUpperBound: judgedTotal ? round((counts.fail + counts.uncertain) / judgedTotal) : 0,
    byAssignee,
    reusedClusters: reusedClusters(unique),
    reusedPhotos: unique.filter(hasReusedFlag).length,
    recurrences,
    flagCounts,
    worst,
  };
}

/**
 * Pure: the audit items' recurrences plus the links the post-audit recurrence sweep recorded for
 * open work items (jobs/recurrenceSweep.js), one entry per (issueKey, of) pair.
 */
export function mergeRecurrences(recurrences = [], links = []) {
  const out = [...recurrences];
  const seen = new Set(out.map((r) => `${r.issueKey}>${r.of}`));
  for (const l of links || []) {
    if (!l?.issueKey || !l?.of || seen.has(`${l.issueKey}>${l.of}`)) continue;
    seen.add(`${l.issueKey}>${l.of}`);
    out.push({ issueKey: l.issueKey, of: l.of, ...(l.distance != null ? { distance: l.distance } : {}), source: 'sweep' });
  }
  return out;
}

async function recordedRecurrenceLinks(projectKey) {
  try {
    return await listRecurrenceLinks(projectKey);
  } catch {
    return [];
  }
}

/**
 * Security review: audit rows were collected as the app, so they can include work items hidden from
 * the caller by an issue security level. Keeps only the items the calling user can see, clears
 * references (recurrence, reused-photo sources in flag details) to items they cannot, and drops
 * recurrence links touching hidden items. Aggregates are then computed over the visible items only.
 */
export async function visibleAuditView(items, links = [], cache = createAccessCache()) {
  const refs = new Set();
  for (const i of items) {
    refs.add(i.issueKey);
    for (const k of reusedFromKeys(i)) refs.add(k);
    for (const k of recurrenceKeys(i)) refs.add(k);
  }
  for (const l of links || []) {
    if (l?.issueKey) refs.add(l.issueKey);
    if (l?.of) refs.add(l.of);
  }
  const visible = await visibleIssueKeys([...refs], cache);
  const can = (k) => visible.has(String(k ?? '').toUpperCase());
  const kept = items
    .filter((i) => can(i.issueKey))
    .map((i) => ({ ...i, recurrenceOf: i.recurrenceOf && can(i.recurrenceOf) ? i.recurrenceOf : null }));
  // The technician's quoted comment is free text too ("Same leak as SEC-12"), and the reasons quote flag details
  // ("The after photo is already attached to SEC-12."): hidden keys in them are redacted like flag details.
  // The evidence object holds its own copy of the claim, reasons and flags, so it is redacted as a whole.
  const redacted = await redactInvisibleKeys(
    kept.map((i) => ({ flags: i.flags ?? [], reasons: i.reasons ?? [], claim: i.claim ?? null, evidence: i.evidence ?? null })),
    { cache },
  );
  return {
    items: kept.map((i, n) => {
      const r = redacted[n];
      const out = { ...i, flags: r.flags };
      if ('reasons' in i) out.reasons = r.reasons;
      if ('claim' in i) out.claim = r.claim;
      if (i.evidence) out.evidence = r.evidence;
      return out;
    }),
    links: (links || []).filter((l) => can(l?.issueKey) && can(l?.of)),
  };
}

export async function buildAuditReport(projectKey, { cache = createAccessCache() } = {}) {
  await ensureSchema();
  const run = await withTruncation(await getLatestAuditRun(projectKey)); // + truncatedFrom when the run was capped
  if (!run) return { run: null, items: [], summary: summarizeAudit([]) };
  const [rows, allLinks] = await Promise.all([listAuditItems(run.id), recordedRecurrenceLinks(projectKey)]);
  const unique = dedupeItems(rows);
  const { items, links } = await visibleAuditView(unique.map(normalizeItem), allLinks, cache);
  const summary = summarizeAudit(items);
  const recurrences = await withRecurrenceStubs(mergeRecurrences(summary.recurrences, links), items);
  return { run: visibleRun(run, items, unique.length - items.length), items, summary: { ...summary, recurrences } };
}

/**
 * The run row was counted as the app, over every work item. When some are hidden from the caller, its
 * numbers are recounted over the visible items so the gap does not tell how many are hidden: Done work
 * items without photos and the cap's "of N" are left out, since they can't be told apart.
 */
export function visibleRun(run, items, hidden) {
  if (!run || !(hidden > 0)) return run;
  const { truncatedFrom: _truncatedFrom, ...rest } = run;
  const eligible = Math.max(items.length, (Number(run.eligible) || 0) - hidden);
  const { processed, counts, reusedPhotos, recurrences } = deriveProgress(items, eligible);
  return { ...rest, total: eligible, eligible, processed, counts, reusedPhotos, recurrences };
}

/**
 * visibleRun for a caller that has the run row but not its items (the item drill-down, starting an audit,
 * Rovo): reads the run's items and recounts the row over the ones the caller can see.
 */
export async function visibleRunFor(run, cache = createAccessCache()) {
  if (!run?.id) return run;
  const unique = dedupeItems(await listAuditItems(run.id));
  const visible = await visibleIssueKeys(unique.map((i) => i.issueKey), cache);
  const items = unique.filter((i) => visible.has(String(i.issueKey ?? '').toUpperCase())).map(normalizeItem);
  return visibleRun(run, items, unique.length - items.length);
}

/** Most work items outside the audit a report describes for "Came back" (one getIssue + getState each). */
export const MAX_RECURRENCE_STUBS = 20;

/**
 * Sweep links usually name OPEN work items (a new report of an old problem), which are not audit items,
 * so the page has nothing to draw for them. Adds `issue` (the newer key) / `ofIssue` (the older key)
 * with just enough to show and open them: summary, before/after photo ids, Ghostline status, open/done.
 * The links were already filtered to work items the caller can see (visibleAuditView).
 */
export async function withRecurrenceStubs(recurrences = [], items = []) {
  const known = new Set(items.map((i) => i.issueKey));
  const keys = [
    ...new Set(
      recurrences
        .filter((r) => r?.source === 'sweep')
        .flatMap((r) => [r.issueKey, r.of])
        .filter((k) => typeof k === 'string' && !known.has(k)),
    ),
  ].slice(0, MAX_RECURRENCE_STUBS);
  if (!keys.length) return recurrences;
  const stubs = new Map();
  await mapLimit(keys, 5, async (key) => {
    const [issue, state] = await Promise.all([
      Promise.resolve().then(() => getIssue(key, ['summary', 'status'])).catch(() => null),
      Promise.resolve().then(() => getState(key)).catch(() => null),
    ]);
    if (!issue && !state) return;
    stubs.set(key, {
      issueKey: key,
      summary: issue?.fields?.summary ?? '',
      beforeId: state?.baseline?.before?.attachmentId ?? null,
      afterId: state?.verdict?.after?.attachmentId ?? null,
      status: state?.status ?? null,
      open: issue ? issue.fields?.status?.statusCategory?.key !== 'done' : null,
    });
  });
  return recurrences.map((r) =>
    r?.source !== 'sweep'
      ? r
      : { ...r, ...(stubs.has(r.issueKey) ? { issue: stubs.get(r.issueKey) } : {}), ...(stubs.has(r.of) ? { ofIssue: stubs.get(r.of) } : {}) },
  );
}

// ---------------------------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------------------------

/** Uncertain verdicts to review; live-check items (tools/live-check) never reach a reviewer. */
export function reviewQueueJql(projectKey) {
  const scope = projectKey ? ` AND project = "${assertProjectKey(projectKey)}"` : '';
  return excludeLivecheck(`ghostlineStatus = ${STATUS.UNCERTAIN}${scope} ORDER BY updated DESC`);
}

/**
 * Uncertain verdicts awaiting a reviewer, limited to projects the calling user can browse.
 * Each record is held against Ghostline's seal, its verdict text included (reviewSealMatches, the check
 * applyReview makes): a record changed outside Ghostline can't be reviewed, so it is left out, and a row
 * whose seal could not be read is marked `recordUnchecked` (applyReview checks it again). With
 * `withChanged` (the Rovo list-review-queue, which names the rows it leaves out) a changed row is kept
 * and marked `recordChanged` instead.
 */
export async function fetchReviewQueue(projectKey, { withChanged = false } = {}) {
  const key = projectKey ? await assertProjectAccess(projectKey) : null;
  // `labels` too: a lagging JQL index can still return a live-check item.
  const issues = ((await searchJql(reviewQueueJql(key), ['summary', 'project', 'labels', 'status'], REVIEW_QUEUE_LIMIT)) ?? []).filter((i) => !isLivecheckIssue(i));
  const access = new Map();
  if (key) access.set(key, true);
  const projectKeys = [...new Set(issues.map((i) => i.fields?.project?.key ?? i.key.split('-')[0]))];
  await mapLimit(
    projectKeys.filter((p) => !access.has(p)),
    5,
    async (p) => access.set(p, await userHasPermissions({ projectKey: p }, ['BROWSE_PROJECTS']).catch(() => false)),
  );
  const inProjects = issues.filter((i) => access.get(i.fields?.project?.key ?? i.key.split('-')[0]));
  // The search ran as the app: also apply issue-level security for the caller (security review).
  const cache = createAccessCache();
  const seen = await visibleIssueKeys(inProjects.map((i) => i.key), cache);
  const visible = inProjects.filter((i) => seen.has(String(i.key).toUpperCase())).slice(0, REVIEW_QUEUE_LIMIT);
  // Moved work items keep their seal under the key they had (#357): a bounded number of history reads.
  const lookups = moveLookups();
  const rows = await mapLimit(visible, 10, async (issue) => {
    const state = await getState(issue.key).catch(() => null);
    // The JQL index can lag behind the property: drop items that were already reviewed.
    if (state && state.status !== STATUS.UNCERTAIN) return null;
    const problem = await recordProblem(issue.key, state, lookups, reviewSealMatches);
    if (problem === RECORD.CHANGED && !withChanged) return null;
    const verdict = state?.verdict ?? null;
    return {
      ...recordMarks(problem),
      issueKey: issue.key,
      summary: issue.fields?.summary ?? '',
      projectKey: issue.fields?.project?.key ?? issue.key.split('-')[0],
      // An audit item is already closed as Done: the review settles its verdict, it does not unblock anything.
      open: issue.fields?.status?.statusCategory?.key !== 'done',
      verdict: verdict?.verdict ?? VERDICT.UNCERTAIN,
      confidence: verdict?.confidence ?? state?.confidence ?? null,
      reasons: verdict?.reasons ?? [],
      flags: verdict?.flags ?? [],
      beforeId: state?.baseline?.before?.attachmentId ?? null,
      afterId: verdict?.after?.attachmentId ?? null,
      defectLabel: state?.baseline?.defectLabel ?? null,
      samePlace: verdict?.samePlace ?? null,
      defectResolved: verdict?.defectResolved ?? null,
      claimSupported: verdict?.claimSupported ?? null,
      resolutionComment: verdict?.resolutionComment ?? null,
      // Boxes are in the analysed image space; the sizes let the UI scale them onto any rendering.
      defectBox: state?.baseline?.defectBox ?? null,
      beforeSize: state?.baseline?.before?.analysedSize ?? null,
      afterRegionBox: verdict?.afterRegionBox ?? null,
      remainingDefectBox: verdict?.remainingDefectBox ?? null,
      afterSize: verdict?.after?.analysedSize ?? null,
      updatedAt: state?.updatedAt ?? null,
    };
  });
  // Flag details can name other work items (e.g. the source of a reused photo): hide the ones the caller cannot see.
  return redactInvisibleKeys(rows.filter(Boolean), { cache, allow: rows.filter(Boolean).map((r) => r.issueKey) });
}

/** Marks the work item's row in the project's latest audit as reviewed (override_pass / override_fail). */
export async function recordReviewOnAudit(projectKey, issueKey, status, review) {
  const run = await getLatestAuditRun(projectKey);
  if (!run?.id) return false;
  const item = await getAuditItem(run.id, issueKey);
  if (!item) return false;
  const note = `Reviewer ${status === STATUS.OVERRIDDEN_PASS ? 'approved' : 'rejected'} this fix${review?.note ? `: "${review.note}"` : '.'}`;
  const reasons = [note, ...(item.reasons ?? []).filter((r) => !/^Reviewer (approved|rejected) this fix/.test(String(r)))];
  await setAuditItemReview(run.id, issueKey, status, reasons);
  await recountAuditRun(run.id);
  return true;
}

/**
 * Applies a reviewer decision: issue property, SQL calibration row, comment, labels, photo index.
 * `strictSeparation` (the Rovo / MCP decide-review action): a named reviewer is required and nobody,
 * a Jira admin included, may decide on a fix they are the assignee of or took the after photo for.
 * @returns {Promise<{ok:true, status:string, doneBlocked?:boolean}>} doneBlocked only on a rejection:
 *   false where Jira does not block Done (gate off, project not enforced) or the work item is closed.
 */
export async function applyReview({ issueKey, decision, note, reviewerAccountId, strictSeparation = false }) {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) throw new UserError("That isn't a work item key. Use one like FAC-123.");
  if (strictSeparation && !reviewerAccountId) throw new UserError("Ghostline couldn't tell who is reviewing, so nothing was changed. Sign in as the reviewer and try again.");
  if (decision !== 'approve' && decision !== 'reject') throw new UserError('A review is either approve or reject. Nothing was changed.');
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE) : '';
  // Reviewer authority (security review): a project admin or Jira admin, never just an editor. The
  // assignee / technician typically holds EDIT_ISSUES and must not be able to approve their own work.
  const access = createAccessCache();
  const perms = await userPermissions({ issueKey }, ['BROWSE_PROJECTS', REVIEWER_PERMISSION], access);
  const jiraAdmin = perms.BROWSE_PROJECTS ? await isJiraAdmin(access) : false;
  if (!perms.BROWSE_PROJECTS || !(perms[REVIEWER_PERMISSION] || jiraAdmin)) {
    throw new UserError("You don't have permission to review this work item: reviews need the Administer Projects permission.");
  }
  const [state, sealHere, job, issue] = await Promise.all([
    getState(issueKey),
    readStateSeal(issueKey),
    Promise.resolve().then(() => getJob(issueKey)).catch(() => null),
    // `project`: its type decides whether the review comment is an internal note (pipeline/teamComment.js).
    // `issuetype`: which workflow's Done gate applies to a rejected fix (same read, no extra request).
    Promise.resolve().then(() => getIssue(issueKey, ['assignee', 'attachment', 'labels', 'status', 'project', 'issuetype'])).catch(() => null),
  ]);
  if (!state?.verdict) throw new UserError('Ghostline has no result on this work item to review yet.');
  // The seal is stored per key, so a work item that was moved to another project since has it under the
  // key it had: the lookup the Done gate and the Rovo answers use (#357). When that can't be read the
  // record is not known to be changed, so the review is refused for now, not sent back to the panel.
  let seal = sealHere;
  if (!seal) {
    const earlier = await sealUnderPreviousKeys(issueKey);
    if (earlier.unread) throw new UserError(`Ghostline couldn't check its own record of ${issueKey} just now, so nothing was changed. Try again in a moment.`);
    seal = earlier.seal;
  }
  // The issue property is writable by anyone with Edit work items: only review a record the app wrote,
  // its verdict text included (the calibration row, the comment and the evidence quote it), and never
  // re-seal a forged one below.
  if (!reviewSealMatches(state, seal)) {
    throw new UserError("The Ghostline record on this work item was changed outside Ghostline, so it can't be reviewed. Verify the fix again from the Ghostline panel first.");
  }
  // A verification that died (consumer killed, push failed) must not lock the item out of review.
  if (state.status === STATUS.VERIFYING && !isStaleVerifying(state, job)) {
    throw new UserError('Ghostline is still verifying this fix. Review it when the check finishes.');
  }
  const current = settledStatus(state);
  if (OVERRIDE_STATUSES.has(current)) {
    // One decision per AFTER photo: only a Jira admin may overturn an existing reviewer decision.
    if (!jiraAdmin) throw new UserError('A reviewer already decided on this after photo. Only a Jira admin can change that decision.');
  } else if (![STATUS.UNCERTAIN, STATUS.FAIL, STATUS.PASS].includes(current)) {
    throw new UserError('Ghostline has no current result on this work item to review.');
  }
  // The work item decides who may not review it (below), whether it is closed and how the review
  // comment is posted. Without it none of that is known, so nothing is decided: a failed read must
  // never let the assignee or the capturer through as "nobody" (#354).
  if (!issue) throw new UserError("Ghostline couldn't read this work item from Jira, so nothing was changed. Try again in a moment.");
  // Separation of duties: the assignee or the person who took the AFTER photo cannot review it.
  const afterId = String(state.verdict?.after?.attachmentId ?? '');
  const afterPhoto = afterId ? (issue?.fields?.attachment ?? []).find((a) => String(a?.id) === afterId) : null;
  // A photo attached in Jira names its author. One captured in the Ghostline panel is uploaded by the
  // app, so its author is the app: the capture record says whether this reviewer took it (#338).
  const uploader = afterPhoto?.author?.accountId ?? null;
  const assignee = issue?.fields?.assignee?.accountId ?? null;
  if (reviewerAccountId && (!jiraAdmin || strictSeparation)) {
    let own = reviewerAccountId === assignee || reviewerAccountId === uploader;
    if (!own && afterPhoto?.filename) {
      own = await wasCapturedBy(issue.id, afterPhoto.filename, reviewerAccountId).catch((err) => {
        console.error(`[ghostline] review of ${issueKey}: capture record not read:`, err);
        throw new UserError("Ghostline couldn't check who took this after photo, so nothing was changed. Try again in a moment.");
      });
    }
    if (own) throw new UserError("You can't review your own fix: you are its assignee or you took its after photo. Ask another reviewer to approve or reject it.");
  }

  // An audited Done work item from the review queue: the Done gate has nothing left to block.
  const closed = issue?.fields?.status?.statusCategory?.key === 'done';
  // Only a rejection on an open work item can say "Done stays blocked", and only where Jira blocks it
  // (src/jobs/effects.js readGate, the evidence comment's rule). Started now so the lookup (cached
  // per project; never throws) runs alongside the SQL writes below.
  const gateRead = decision === 'reject' && !closed ? readGate(issueKey, { issueTypeId: issue?.fields?.issuetype?.id ?? null }) : null;

  const at = new Date().toISOString();
  const status = decision === 'approve' ? STATUS.OVERRIDDEN_PASS : STATUS.OVERRIDDEN_FAIL;
  const review = { reviewerAccountId: reviewerAccountId ?? null, decision, note: cleanNote, at };

  // Calibration row first: if SQL is unavailable the reviewer sees the error and nothing changed,
  // so a retry never records a duplicate decision or leaves the issue and the history disagreeing.
  const projectKey = issueKey.split('-')[0].toUpperCase();
  const model = state.verdict;
  // A live-check work item (tools/live-check) is a deployment test: its review never calibrates the model.
  const livecheck = isLivecheckIssue(issue);
  // Nor does a decision on a Needs review verdict the AI never judged (budget paused, outage, no before
  // photo, unreadable photo): the model was not unsure, it never looked.
  const neverJudged = verdictNeverJudged(model);
  await ensureSchema();
  if (!livecheck && !neverJudged) {
    await recordReview({
      issueKey,
      projectKey,
      modelVerdict: model.verdict,
      modelConfidence: Number(model.confidence) || 0,
      decision,
      note: cleanNote,
      defectLabel: state.baseline?.defectLabel ?? '',
      reviewerAccountId: reviewerAccountId ?? null,
      at,
    });
  }
  await setState(issueKey, { status, review, priorStatus: null });

  // Side effects are best-effort: the decision itself is already stored.
  // Unknown gate state keeps the usual "blocked" wording (as in the evidence comment).
  const doneBlocked = gateRead ? !gateOffReason(await gateRead) : false;
  const outcome =
    decision === 'approve'
      ? closed
        ? 'Fix approved. The work item is already closed; the audit now counts it as fixed.'
        : 'Fix approved. Done is allowed.'
      : closed
        ? 'Fix rejected. The work item is already closed: reopen it so the work is redone.'
        : doneBlocked
          ? 'Fix rejected. Done stays blocked until a new after photo shows the fix.'
          : 'Fix rejected. A new after photo is needed to show the fix.';
  const verdictWord = { [VERDICT.PASS]: 'Verified', [VERDICT.FAIL]: 'Not fixed', [VERDICT.UNCERTAIN]: 'Needs review' }[model.verdict] || 'Needs review';
  const pct = Number(model.confidence);
  const paragraphs = [
    [{ text: 'Ghostline review: ', bold: true }, outcome],
    `Before the review, Ghostline's verdict was ${verdictWord}${model.confidence != null && Number.isFinite(pct) ? ` (${certaintyText(Math.round(pct))})` : ''}.`,
    cleanNote ? `Reviewer note: ${cleanNote}` : null,
  ];
  const effects = [
    // The reviewer's note and the model's certainty are for the team: internal on a service project.
    addTeamComment(issueKey, adfText(paragraphs), { issue }),
    removeLabels(issueKey, decision === 'approve' ? [REVIEW_LABEL, FAIL_LABEL] : [REVIEW_LABEL]),
    decision === 'reject' ? addLabels(issueKey, [FAIL_LABEL]) : null,
    updateIssuePhotoStatus(issueKey, status, { role: 'after' }),
    // The latest audit shows the decision now, not only after the next audit run.
    recordReviewOnAudit(projectKey, issueKey, status, review),
    // Capped so the review resolver always answers inside the 25s platform limit (publishEvidence
    // itself skips live-check items).
    publishEvidence(issueKey, { ...state, status, review }, { timeoutMs: 8000 }),
  ].filter(Boolean);
  const settled = await Promise.allSettled(effects);
  for (const r of settled) {
    if (r.status === 'rejected') console.warn(`[ghostline] review side effect failed for ${issueKey}:`, r.reason?.message);
  }
  // doneBlocked (rejections only): whether Jira keeps blocking Done, so the audit page and Rovo say what is true.
  return decision === 'reject' ? { ok: true, status, doneBlocked } : { ok: true, status };
}

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

/** `{ projects, truncated }`: truncated when the user can see more projects than the 500 read here. */
export async function projectPage() {
  const projects = [];
  let truncated = true;
  let startAt = 0;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ startAt: String(startAt), maxResults: '50', orderBy: 'name' });
    const res = await api.asUser().requestJira(route`/rest/api/3/project/search?${params}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Jira didn't return the project list (HTTP ${res.status}). Try again in a moment.`);
    const body = await res.json();
    const values = body?.values ?? [];
    projects.push(...values.map((p) => ({ key: p.key, name: p.name })));
    if (body?.isLast !== false || values.length === 0) {
      truncated = false;
      break;
    }
    startAt += values.length;
  }
  return { projects, truncated };
}

/** The project list; `{ withTruncated: true }` asks for `{ projects, truncated }` instead of the plain array. */
export async function handleListProjects({ payload } = {}) {
  const page = await projectPage();
  return payload?.withTruncated ? page : page.projects;
}

/** One project by key, as the user: the pickers use it for a project past the end of the list. */
export async function handleFindProject({ payload } = {}) {
  let key;
  try {
    key = assertProjectKey(String(payload?.projectKey ?? '').trim());
  } catch (e) {
    throw new UserError(e.message);
  }
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${key}`, { headers: { Accept: 'application/json' } });
  if ([401, 403, 404].includes(res.status)) throw new UserError(`Project ${key} wasn't found, or you don't have access to it.`);
  if (!res.ok) throw new Error(`Jira didn't return project ${key} (HTTP ${res.status}). Try again in a moment.`);
  const p = await res.json();
  return { key: p.key, name: p.name };
}

/** Audit windows the UI offers; any other request is snapped up to the next one (security review). */
export const AUDIT_WINDOWS = [30, 90, 180, 365];
export const snapAuditDays = (days) => AUDIT_WINDOWS.find((w) => w >= normalizeDays(days)) ?? AUDIT_WINDOWS.at(-1);

/**
 * True while a run is still queued or scanning/verifying (same freshness rule as jobs/audit.js reusableRun):
 * `lastItemAt` is when it last recorded a work item, so a long run that is still moving stays active.
 */
export function activeRun(run, now = Date.now(), lastItemAt = null) {
  if (!run) return false;
  const age = now - Date.parse(run.startedAt ?? '');
  if (!Number.isFinite(age)) return false;
  return (run.state === 'running' && (age < RUN_REUSE_MS || now - Date.parse(lastItemAt) < RUN_REUSE_MS)) || (run.state === 'queued' && age < QUEUED_REUSE_MS);
}

/**
 * The run with `lastItemAt` (when it last recorded a work item; lastItemAtFor only reads it for a running
 * run older than RUN_REUSE_MS). The Audit page calls a run stalled from it, by the same rule as activeRun,
 * so it only offers "Run the audit again" once that would really start a new run.
 */
const withLastItemAt = (run, lastItemAt) => (run && lastItemAt ? { ...run, lastItemAt } : run);

/** How long a finished run counts as fresh for Rovo/MCP run-fix-audit (no silent re-run on top of it). */
export const RECENT_DONE_MS = 60 * 60 * 1000;

/** True when `run` finished within RECENT_DONE_MS and covers at least `days` (already snapped). */
export function recentDoneRun(run, days, now = Date.now()) {
  if (!run || run.state !== 'done') return false;
  const age = now - Date.parse(run.finishedAt ?? '');
  return Number.isFinite(age) && age >= 0 && age < RECENT_DONE_MS && Number(run.days) >= days;
}

/**
 * Starts an audit for the calling user (security review): each run spends model calls on every Done
 * item and replaces the report everyone sees, so it needs reviewer authority (project admin or Jira
 * admin), `days` is snapped to the UI's windows, and a project has at most one active run (an active
 * run is returned instead of starting a parallel one). `reuseRecentDone` (Rovo/MCP only) also
 * returns a run that finished within the last hour and covers the window, so an agent never restarts
 * an audit that just finished (a new run blanks the report everywhere until it has results); the UI's
 * "Run audit" button keeps re-running on purpose.
 */
export async function startAuditAuthorized(projectKey, days, { reuseRecentDone = false } = {}) {
  const key = await assertProjectAccess(projectKey);
  if (!(await canReview({ projectKey: key }))) {
    throw new UserError(`Starting an audit needs the Administer Projects permission on ${key}. Ask a project admin to run it; you can still read the latest report.`);
  }
  await ensureSchema();
  const windowDays = snapAuditDays(days);
  const latest = await getLatestAuditRun(key).catch(() => null);
  const lastItemAt = await lastItemAtFor(latest);
  // The run row was counted as the app: recounted over the work items this caller can see, as in the report.
  if (activeRun(latest, Date.now(), lastItemAt)) return { projectKey: key, run: withLastItemAt(await visibleRunFor(latest), lastItemAt) };
  if (reuseRecentDone && recentDoneRun(latest, windowDays)) return { projectKey: key, run: await visibleRunFor(latest), reused: true };
  const started = await startAudit({ projectKey: key, days: windowDays });
  // The run has started: a failed recount must not report the start as failed.
  return { projectKey: key, run: await visibleRunFor(started).catch(() => started) };
}

export async function handleStartAudit(req) {
  const { projectKey, days = 180 } = req.payload ?? {};
  const { run } = await startAuditAuthorized(projectKey, days);
  return { run };
}

export async function handleGetAuditReport(req) {
  const key = await assertProjectAccess(req.payload?.projectKey);
  const built = await buildAuditReport(key);
  const report = { ...built, run: withLastItemAt(built.run, await lastItemAtFor(built.run)) };
  if (!report.run || !report.items.length) return report;
  const closed = await resolvedDates(key, report.run);
  return { ...report, items: report.items.map((it) => ({ ...it, resolvedAt: closed.get(it.issueKey) ?? null })) };
}

/** runId -> { at, final, map } (warm-container cache): a finished run's closed dates are read once. */
const resolvedCache = new Map();
const RESOLVED_TTL_MS = 60 * 1000;
const RESOLVED_LOOKUP_MS = 5000;
const DAY_MS = 86400000;

/**
 * issueKey -> Jira resolution date (ISO) for the work items an audit run covered, so the audit page can say
 * "Done 41 days ago". One JQL over the run's window (widened by the run's age, since `resolved >= -Nd` is
 * relative to now). Best effort: a slow or failing search yields an empty map and the page simply omits dates.
 */
export async function resolvedDates(projectKey, run) {
  const hit = resolvedCache.get(run.id);
  if (hit && (hit.final || Date.now() - hit.at < RESOLVED_TTL_MS)) return hit.map;
  const started = Date.parse(run.startedAt ?? '');
  const age = Number.isFinite(started) ? Math.max(0, Math.ceil((Date.now() - started) / DAY_MS)) : 0;
  const days = Math.min(normalizeDays(run.days ?? 180) + age + 1, 3650);
  const jql = `project = "${assertProjectKey(projectKey)}" AND resolved >= -${days}d ORDER BY resolved DESC`;
  let timer;
  try {
    const issues = await Promise.race([
      searchJql(jql, ['resolutiondate'], 1000),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), RESOLVED_LOOKUP_MS);
      }),
    ]);
    const map = new Map();
    for (const i of Array.isArray(issues) ? issues : []) if (i?.key && i.fields?.resolutiondate) map.set(i.key, i.fields.resolutiondate);
    if (map.size) {
      if (resolvedCache.size > 50) resolvedCache.delete(resolvedCache.keys().next().value);
      resolvedCache.set(run.id, { at: Date.now(), final: run.state === 'done' || run.state === 'error', map });
    }
    return map;
  } catch (e) {
    console.warn(`[ghostline] could not read closed dates for ${projectKey}:`, e?.message ?? e);
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Item drill-down: one audit item with its AuditItemEvidence (answers, confidences, boxes,
 * analysed sizes). Payload { projectKey, issueKey, runId? } (runId defaults to the latest run).
 */
export async function handleGetAuditItem(req) {
  const { projectKey, issueKey, runId } = req.payload ?? {};
  const key = await assertProjectAccess(projectKey);
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey) || issueKey.split('-')[0].toUpperCase() !== key.toUpperCase()) {
    throw new UserError("That work item isn't in the selected project.");
  }
  await ensureSchema();
  const run = runId ? await getAuditRun(String(runId)) : await getLatestAuditRun(key);
  if (!run || run.projectKey !== key) return { run: null, item: null };
  // Issue security: the project check above does not cover a restricted work item (security review).
  const cache = createAccessCache();
  // The run row was counted as the app: recounted over the work items this caller can see, as in the report.
  const answer = async (shown) => ({ run: await visibleRunFor(run, cache), item: shown });
  if (!(await canBrowseIssue(issueKey, cache))) return answer(null);
  const item = await getAuditItem(run.id, issueKey);
  if (!item) return answer(null);
  const { items } = await visibleAuditView([normalizeItem(item)], [], cache);
  return answer(items[0] ?? null);
}

export async function handleListReviewQueue(req) {
  return fetchReviewQueue(req.payload?.projectKey || null);
}

export async function handleSubmitReview(req) {
  const { issueKey, decision, note } = req.payload ?? {};
  return applyReview({ issueKey, decision, note, reviewerAccountId: req.context?.accountId });
}

export async function handleGetCalibration(req) {
  const key = await assertProjectAccess(req.payload?.projectKey);
  await ensureSchema();
  // Same threshold the verify job uses (admin PASS minimum + calibration resets); plain SQL as fallback.
  const [cal, recent] = await Promise.all([effectiveCalibration(key).catch(() => calibration(key)), recentReviews(key, 6)]);
  if (cal?.unavailable) throw new Error(cal.error);
  const resetAt = cal?.resetAt ?? null;
  // Issue security (as in buildAuditReport): the project check above does not cover restricted work
  // items, so decisions on work items the caller cannot browse are left out. The page never shows who
  // reviewed, so the reviewer's account id is not sent either.
  const counted = decisionsSince(recent ?? [], resetAt);
  const cache = createAccessCache();
  const visible = await visibleIssueKeys(counted.map((r) => r?.issueKey), cache);
  const shown = counted
    .filter((r) => visible.has(String(r?.issueKey ?? '').toUpperCase()))
    .map(({ reviewerAccountId, ...r }) => r);
  // Notes can mention other work items: hide the ones the caller cannot browse.
  const recentVisible = await redactInvisibleKeys(shown, { cache, allow: [...visible] });
  return {
    threshold: cal?.threshold ?? THRESHOLDS.PASS_MIN_CONFIDENCE,
    agreementRate: cal?.agreementRate ?? null,
    total: cal?.total ?? 0,
    decided: cal?.decided ?? 0,
    uncertainReviewed: cal?.uncertainReviewed ?? 0,
    uncertainApproved: cal?.uncertainApproved ?? 0,
    // The admin "PASS minimum" the threshold starts from (calibration shifts it), whether reviewer
    // decisions move it yet, and when an admin last reset calibration.
    passMinConfidence: cal?.passMinConfidence ?? THRESHOLDS.PASS_MIN_CONFIDENCE,
    calibrated: Boolean(cal?.calibrated),
    resetAt,
    // Only decisions that still count (made after a reset) on work items the caller can browse.
    recent: recentVisible,
  };
}

export async function handleGetImage(req) {
  const { attachmentId, maxEdge = 1024 } = req.payload ?? {};
  return loadImageDataUrl(attachmentId, maxEdge);
}

// @forge/resolver is CommonJS: native Node ESM sees `{ default: Resolver }`, bundlers see the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
resolver.define('listProjects', safe('listProjects', handleListProjects));
resolver.define('findProject', safe('findProject', handleFindProject));
resolver.define('startAudit', safe('startAudit', handleStartAudit));
resolver.define('getAuditReport', safe('getAuditReport', handleGetAuditReport));
resolver.define('getAuditItem', safe('getAuditItem', handleGetAuditItem));
resolver.define('listReviewQueue', safe('listReviewQueue', handleListReviewQueue));
resolver.define('submitReview', safe('submitReview', handleSubmitReview));
resolver.define('getCalibration', safe('getCalibration', handleGetCalibration));
resolver.define('getImage', safe('getImage', handleGetImage));
resolver.define('getGraphStatus', safe('getGraphStatus', (req) => handleGetGraphStatus(req, userHasPermissions)));
resolver.define('publishEvidenceToGraph', safe('publishEvidenceToGraph', (req) => handlePublishEvidenceToGraph(req, userHasPermissions)));
// One-click sample data installer (src/resolvers/sampleData.js).
for (const [name, fn] of Object.entries(SAMPLE_RESOLVERS)) resolver.define(name, fn);
// Publish the audit as a Confluence "Fix quality report" (src/resolvers/confluence.js).
registerConfluence(resolver);

export const auditResolver = resolver.getDefinitions();

