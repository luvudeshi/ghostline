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
import { recurrenceMaxDistance, getSettings, applyGatePolicy, forensicThresholds } from '../settings.js';
import { decideGate, EXEMPT_LABEL } from '../validator/doneGate.js';
import { normalizeDays } from '../jobs/audit.js';
import { photosForIssue, queueVerify, jobInFlight, reviewerDecided, assertMayVerify, userHasPermissions } from '../resolvers/panel.js';
import { redactInvisibleKeys, canReview } from '../security/access.js';
import { OVERRIDE_STATUSES, settledStatus, verdictNeverJudged } from '../jobs/status.js';
import { applyReview, assertProjectAccess, buildAuditReport, fetchReviewQueue, normalizeItem, startAuditAuthorized } from '../resolvers/audit.js';
import { loadHistory, spanDays } from '../resolvers/panelHistory.js';
import { findRootCause } from '../resolvers/panelRootCause.js';
import { publishAuditReport } from './publishReport.js';
import { sanitizeResult, cleanAuditData, cleanStateText, cleanUserText } from './untrusted.js';
import { reviewSealMatches } from '../security/stateSeal.js';
import { RECORD, recordProblem, recordMarks, recordMessage, sealedStatus, sealedStub, storedState, storedFlags, storedPercent, storedReasons, trustedVerdictStatus } from './trust.js';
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
  nextStep,
  recurrenceSummary,
  hasRepairHistory,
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

export const REOPENED_MESSAGE = 'This work item was reopened after Done, so the earlier result no longer counts. A new after photo of the repair is needed.';
/** A check is running: there is no result for the new after photo yet. */
const VERIFYING_MESSAGE = 'Verifying fix. The check is still running; ask for the result again in a minute.';

/**
 * True when the stored verdict is older than the last reopen (src/triggers/issueUpdated.js). Reopening
 * resets the status but keeps the old verdict in the record, so that verdict is no longer the current
 * result. A verdict from a check after the reopen is current and is kept.
 */
function verdictBeforeReopen(state) {
  if (!state?.verdict || typeof state.reopenedAt !== 'string') return false;
  const reopened = Date.parse(state.reopenedAt);
  const judged = Date.parse(state.verdict.createdAt ?? '');
  return Number.isFinite(reopened) && !(Number.isFinite(judged) && judged > reopened);
}

/** The state with a verdict from before the last reopen left out (verdictBeforeReopen). */
const withoutStaleVerdict = (state) => (verdictBeforeReopen(state) ? { ...state, verdict: null, review: null, confidence: null } : state);

/**
 * Compact, model-friendly view of the Ghostline state of one issue.
 * `problem` (RECORD, src/rovo/trust.js) says the stored record failed Ghostline's seal: nothing of it is
 * reported then, only status `none`, the mark (`recordChanged` or `recordUnchecked`) and the reason.
 * A record that is reported has each field held to its type first (storedState), because the seal
 * covers the status and the verified after photo, not the rest of the user-writable record.
 */
export function compactState(issueKey, stored, problem = null) {
  if (problem) return { issueKey, status: STATUS.NONE, gateOpen: false, ...recordMarks(problem), message: recordMessage(issueKey, problem) };
  const read = storedState(stored);
  const reopened = verdictBeforeReopen(read);
  const state = withoutStaleVerdict(read);
  if (!state || state.status === STATUS.NONE) {
    return { issueKey, status: STATUS.NONE, message: 'Ghostline has not read any photos on this work item yet.' };
  }
  // While a check runs, the record still holds the previous photo's verdict (queueVerify keeps it):
  // none of it describes the new photo, so nothing of it is reported until the check finishes.
  const running = state.status === STATUS.VERIFYING;
  const v = running ? null : (state.verdict ?? null);
  return {
    issueKey,
    status: state.status,
    gateOpen: GATE_ALLOWED_STATUSES.includes(state.status),
    verdict: v?.verdict ?? null,
    confidence: v?.confidence ?? (running ? null : state.confidence) ?? null,
    samePlace: v?.samePlace ?? null,
    defectResolved: v?.defectResolved ?? null,
    claimSupported: v?.claimSupported ?? null,
    // False when there was no resolution comment: claimSupported is then a placeholder, not an answer.
    claimApplicable: v ? claimApplies(v) : false,
    // False when the AFTER photo was judged a different place, so the defect crops were never compared.
    defectAssessed: v ? !defectNotAssessed(v) : false,
    reasons: (v?.reasons ?? []).slice(0, 6),
    flags: v?.flags ?? [],
    defect: state.baseline
      ? { label: state.baseline.defectLabel ?? null, description: state.baseline.defectDescription ?? null }
      : null,
    beforeAttachmentId: state.baseline?.before?.attachmentId ?? null,
    afterAttachmentId: v?.after?.attachmentId ?? null,
    evidenceAttachmentId: v?.evidenceAttachmentId ?? null,
    resolutionComment: v?.resolutionComment ? String(v.resolutionComment).slice(0, 300) : null,
    review: !running && state.review
      ? { decision: state.review.decision, note: state.review.note ?? '', at: state.review.at }
      : null,
    recurrenceOf: state.recurrenceOf.map((r) => r.issueKey),
    model: v?.model ?? null,
    verifiedAt: v?.createdAt ?? null,
    updatedAt: state.updatedAt ?? null,
    ...(reopened ? { message: REOPENED_MESSAGE } : {}),
    ...(running ? { message: VERIFYING_MESSAGE } : {}),
  };
}

function isFreshResult(state, sinceMs) {
  if (!state || state.status === STATUS.VERIFYING) return false;
  const at = Date.parse(state.verdict?.createdAt ?? state.updatedAt ?? '');
  return Number.isFinite(at) && at >= sinceMs - 1000;
}

/**
 * Polls the issue property until a verdict newer than `sinceMs` lands, or the timeout passes.
 * A fresh record counts only once Ghostline's seal agrees with it (recordProblem). setState writes the
 * seal just after the record, so a record whose seal has not landed yet is read again on the next round
 * instead of being reported as changed. `problem` is set when the last fresh record still failed the seal.
 */
export async function pollForVerdict(issueKey, sinceMs, { intervalMs = POLL_INTERVAL_MS, timeoutMs = POLL_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  let problem = null;
  while (Date.now() + intervalMs <= deadline) {
    await sleep(intervalMs);
    state = await getState(issueKey);
    problem = null;
    if (isFreshResult(state, sinceMs)) {
      problem = await recordProblem(issueKey, state);
      if (!problem) return { state, done: true, problem };
    }
    const job = await getJob(issueKey).catch(() => null);
    if (job?.state === 'error') return { state, done: true, problem, jobError: job.error ?? 'verification failed' };
  }
  return { state, done: false, problem };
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
  // What this answer may report of the stored record (one seal read, src/rovo/trust.js). The decisions
  // below (already judged, reviewer decided) still read the record as stored, as before #303: a record
  // that fails the seal changes what is reported, never which checks run.
  const problem = await recordProblem(issueKey, current);
  const storedStatus = problem ? STATUS.NONE : (storedState(current)?.status ?? STATUS.NONE);
  if (!before) {
    return { issueKey, status: storedStatus, message: 'No before photo is attached, so there is nothing to compare the after photo with.' };
  }
  if (!after) {
    return {
      issueKey,
      status: storedStatus,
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
    // The stored result is the answer only when it is Ghostline's own; otherwise say why there is none.
    if (problem) return { ...compactState(issueKey, current, problem), pending: false };
    return {
      ...(await withDoneGate(compactState(issueKey, current), issueKey, current)),
      pending: false,
      message: OVERRIDE_STATUSES.has(current?.status)
        ? 'A reviewer already decided on this after photo; their decision stands. A new after photo is needed to verify the fix again.'
        : 'This after photo was already checked; this is the stored result. To check the fix again, ask Ghostline to verify it again and force a new check.',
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
    const why = String(err?.message ?? err);
    return { ...(await withDoneGate(compactState(issueKey, current, problem), issueKey, current)), pending: false, message: problem ? `${recordMessage(issueKey, problem)} ${why}` : why };
  }
  const since = Date.now();
  const alreadyRunning = current?.status === STATUS.VERIFYING && jobInFlight(job) && job.kind === 'verify';
  if (!alreadyRunning) await queueVerify(issueKey, { afterAttachmentId: String(after.id) });
  const { state, done, jobError, problem: unsealed } = await pollForVerdict(issueKey, alreadyRunning ? 0 : since);
  // An `error` result is returned as it is (no redaction, no cleaning), so it carries no stored record.
  if (jobError) return { issueKey, pending: false, error: `Verification failed: ${cleanUserText(jobError, 200)}` };
  // A check that finished with a record Ghostline's seal does not back: not "still running".
  if (unsealed) return { ...compactState(issueKey, state, unsealed), pending: false };
  if (!done) {
    return {
      issueKey,
      status: STATUS.VERIFYING,
      pending: true,
      message: VERIFYING_MESSAGE,
    };
  }
  return { ...(await withDoneGate(compactState(issueKey, state), issueKey, state)), pending: false };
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
 * What an answer may say about a work item: `{ state, problem, audited }`.
 * The live record when it has a verdict, or a check is running (that answer is "verifying", never an
 * older audit row); otherwise the latest audit's answer, if any (`audited`), else the live record.
 * The live record is user-writable, so it is checked against Ghostline's seal (one KVS read) and each
 * field is held to its type; when the seal fails, `state` is null and `problem` says why (RECORD).
 * The audit's answer is rebuilt from Forge SQL, which only the app writes, so no seal applies to it.
 * `audited` comes from this code path, never from a `source` field in the record.
 */
async function liveOrAudited(issueKey, live) {
  if (!(live?.verdict || live?.status === STATUS.VERIFYING)) {
    const audit = await auditedState(issueKey);
    if (audit) return { state: audit, problem: null, audited: true };
  }
  const problem = await recordProblem(issueKey, live);
  return { state: problem ? null : storedState(live), problem, audited: false };
}

/**
 * `gateOpen` by the Done gate's own rules (src/validator/doneGate.js checkGate): the verdict on its
 * merits (decideGate: a pass needs its verified after photo still attached), then the admin settings
 * (applyGatePolicy: projects outside the enforced list, Needs review under "allow"). An exempt label is
 * left out, as the gate does before its own self-exempt check, which this answer does not make.
 * `state` is the live record already checked against the seal (liveOrAudited). One issue read as the
 * app (labels, attachments); `settings` as getSettings returns them. False when the work item can't be
 * read, so a failed read never claims Done is allowed.
 */
async function doneGateOpen(issueKey, state, settings) {
  try {
    const issue = await getIssue(issueKey, ['labels', 'attachment']);
    if (!issue) return false;
    const exempt = new Set([EXEMPT_LABEL, settings?.enforcement?.exemptLabel].filter(Boolean));
    const labels = (issue.fields?.labels ?? []).filter((l) => !exempt.has(l));
    const attachmentIds = (issue.fields?.attachment ?? []).map((a) => String(a.id));
    const decision = decideGate({ state, labels, attachmentIds });
    return applyGatePolicy(decision, { settings, issueKey: issue.key || issueKey, labels, state })?.result === true;
  } catch (err) {
    console.warn(`[ghostline] could not work out the Done gate for ${issueKey}:`, err?.message ?? err);
    return false;
  }
}

/**
 * `result` (compactState of `state`, a record the seal backs) with `gateOpen` worked out by the Done
 * gate's rules (doneGateOpen), so every action reports the same `gateOpen` for the same work item. A
 * result without `gateOpen`, or one whose record failed the seal, is returned as it is.
 */
async function withDoneGate(result, issueKey, state) {
  if (!result || !('gateOpen' in result) || result.recordChanged || result.recordUnchecked) return result;
  return { ...result, gateOpen: await doneGateOpen(issueKey, state, await getSettings().catch(() => null)) };
}

/** Fields marking an answer that came from the audit, not from a live check on the work item. */
const auditMarks = (state) => (state?.source === 'audit' ? { source: 'audit', auditRunId: state.audit.runId, auditDays: state.audit.days, gateOpen: null } : {});

async function getFixEvidence(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  await authorizeIssue(issueKey, inv);
  const [live, job] = await Promise.all([getState(issueKey), getJob(issueKey)]);
  const { state, problem, audited } = await liveOrAudited(issueKey, live);
  const result = { ...compactState(issueKey, state, problem), ...(audited ? auditMarks(state) : {}), job: job ? { kind: job.kind, state: job.state, at: job.at } : null };
  if (!problem && !audited && 'gateOpen' in result) result.gateOpen = await doneGateOpen(issueKey, state, await getSettings().catch(() => null));
  return result;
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
      ? `A fresh audit of ${projectKey} finished at ${run.finishedAt}. Use get-audit-report for the results; to run it again, ask Ghostline to start a new audit.`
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

/**
 * The audit report's "Came back" rows. A row can describe a work item outside the audit (`issue`, `ofIssue`)
 * from that work item's own record, so each description goes through sealedStub: one seal read per work
 * item, at most two per row. A work item with no seal under its current key also costs one Jira history
 * read (it may have been moved to another project, #357): at most 20 for the 10 rows an answer carries.
 */
async function sealedRecurrences(rows) {
  const checked = new Map();
  const once = (stub) => {
    const key = String(stub?.issueKey);
    if (!checked.has(key)) checked.set(key, sealedStub(stub));
    return checked.get(key);
  };
  return Promise.all(
    rows.map(async (r) => {
      if (!r || typeof r !== 'object') return r;
      const [issue, ofIssue] = await Promise.all([r.issue === undefined ? undefined : once(r.issue), r.ofIssue === undefined ? undefined : once(r.ofIssue)]);
      return { ...r, ...(issue === undefined ? {} : { issue }), ...(ofIssue === undefined ? {} : { ofIssue }) };
    }),
  );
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
    recurrences: await sealedRecurrences(summary.recurrences.slice(0, 10)),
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

/** Review queue rows one answer lists. */
export const REVIEW_QUEUE_MAX = 20;

async function listReviewQueue(payload) {
  // Only a project the user named filters the queue. Rovo also sends the project of the Jira page the
  // chat was opened from (payload.context.jira); that is not a filter the user asked for.
  const projectKey = projectKeyFrom({ projectKey: payload?.projectKey }, { required: false });
  // Quickest decisions first (one clear soft flag or a claim mismatch), then by recency (stable sort).
  const queue = [...(await fetchReviewQueue(projectKey, { withChanged: true }))].sort((a, b) => reviewEase(a) - reviewEase(b));
  // Each row is read from a work item's stored record, which is user-writable. A row counts as waiting
  // only when Ghostline's seal holds the same Needs review result for the same after photo and the same
  // verdict text: fetchReviewQueue makes that check (the one the review itself makes) and marks each row
  // `recordChanged` or `recordUnchecked`, so this answer and the Ghostline Audit queue agree. Every row
  // is checked, not only the 20 this answer lists (one KVS read per row; fetchReviewQueue returns at
  // most REVIEW_QUEUE_LIMIT), so `count` never includes a row nobody checked. The others are named in
  // `notListed` with the reason, so a hand-written "Needs review" never reaches a reviewer as a real one.
  // A row with no after photo and no write time has no stored record behind it: fetchReviewQueue keeps a
  // row whose record it could not read (a Jira error, or the search index ahead of the property). There
  // is nothing to hold against the seal, so such a row is unchecked, never "changed", and costs no read.
  // A row with no seal under its current key may be a work item that was moved to another project: its
  // history is read for its earlier keys (#357), for at most MOVE_LOOKUPS_MAX rows of one answer. A row
  // past that is unchecked too.
  const noRecord = (q) => q.afterId == null && q.updatedAt == null;
  const problems = queue.map((q) => (noRecord(q) || q.recordUnchecked ? RECORD.UNCHECKED : q.recordChanged ? RECORD.CHANGED : null));
  const waiting = queue.filter((_, i) => !problems[i]);
  const notListed = queue.map((q, i) => (problems[i] ? { issueKey: q.issueKey, reason: problems[i] } : null)).filter(Boolean);
  return {
    projectKey: projectKey ?? null,
    count: waiting.length,
    items: waiting
      .slice(0, REVIEW_QUEUE_MAX)
      .map((q) => ({
        issueKey: q.issueKey,
        summary: q.summary,
        confidence: storedPercent(q.confidence),
        defect: typeof q.defectLabel === 'string' ? q.defectLabel : null,
        topReason: storedReasons(q.reasons)[0] ?? null,
        flags: storedFlags(q.flags).map((f) => f.code),
      })),
    ...(notListed.length ? { notListed } : {}),
  };
}

/** Earlier visits the find-recurrences answer lists: the latest ones, which say what was tried last. */
export const HISTORY_MAX_VISITS = 5;

/** Statuses that carry a live result: a verdict, a reviewer's decision, or a check that is running. */
const LIVE_RESULT = new Set([STATUS.PASS, STATUS.FAIL, STATUS.UNCERTAIN, STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL, STATUS.VERIFYING]);

/**
 * How an earlier visit of a repair history was judged: `{ status, source? }`.
 * The live status when Ghostline's seal backs it. A work item closed before Ghostline checked it live
 * has no live result, and the audit judged it after the close: its answer is then the latest audit's
 * (`source: 'audit'`), the rule get-fix-evidence follows (liveOrAudited), so the two actions agree on
 * the same work item. The seal decides which case applies, never the user-writable record: when the
 * seal holds a live result that the record no longer shows, the status is null and no older audit row
 * stands in for it. One KVS read (and, for a visit with no seal under its current key, one Jira history
 * read: it may have been moved to another project since, #357), plus auditedState's reads when there is
 * no live result. Never throws.
 */
async function visitVerdict(visit) {
  const sealed = await sealedStatus(visit?.issueKey);
  const live = await trustedVerdictStatus(visit, sealed);
  if (LIVE_RESULT.has(sealed)) return { status: live };
  const audit = await auditedState(visit.issueKey);
  return audit ? { status: audit.status, source: 'audit' } : { status: live };
}

/**
 * The repair history of the spot behind a work item that repeats earlier ones (#283), or null when it
 * repeats nothing or the history can't be read (the answer then stays the list of matches).
 *   { visitNumber, spanDays, visits: [{ issueKey, summary, reportedAt, resolvedAt, assignee, verdictStatus,
 *     heldDays, claim }], hiddenCount, truncated, rootCause: { issueKey, summary, statusName, done } |
 *     { hidden: true } | null }
 * `verdictStatus` is one of Ghostline's statuses that the app itself recorded, or null (visitVerdict below:
 * a status from another work item's user-writable record counts only when the seal agrees). A visit with
 * `verdictSource: 'audit'` had no live check: its status is what the latest audit found after it was closed.
 * The visits are what the issue panel shows, from the same function (loadHistory, src/resolvers/panelHistory.js),
 * so the same rules hold: every earlier work item is read as the user, one they can't browse is counted
 * in `hiddenCount` and never named, and `claim` is the technician's words already cleaned and quoted.
 * The only Jira reads beyond loadHistory's walk (bounded by its own caps) are, per listed visit that has
 * no live result, its history (sealedStatus looks for a seal under a key it had before a move) and one
 * by auditedState (it checks the visit is still Done with the photo the audit judged): at most two per
 * visit and HISTORY_MAX_VISITS visits. The root-cause lookup is the panel's (findRootCause), once per call, and it is not
 * given this work item's links to the earlier work items (`earlierKeys`): none of those is a root-cause
 * item, so none is read again for its labels. Read-only.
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
    const verdicts = await Promise.all(shown.map(visitVerdict));
    return {
      // Every earlier visit, shown or hidden, plus this one: the number the panel shows.
      visitNumber: h.visits.length + h.hiddenCount + 1,
      // As the panel does: with a hidden visit the first report can't be placed, so no day count is given.
      spanDays: h.hiddenCount > 0 ? null : spanDays(h.visits, h.current.fields?.created ?? null),
      visits: shown.map((v, i) => ({
        issueKey: v.issueKey,
        summary: v.summary ?? '',
        reportedAt: v.reportedAt ?? null,
        resolvedAt: v.resolvedAt ?? null,
        assignee: v.assignee ?? null,
        verdictStatus: verdicts[i].status,
        ...(verdicts[i].source ? { verdictSource: verdicts[i].source } : {}),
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
  // The record is user-writable: only real work item keys, numeric distances and a hex fingerprint are used.
  const stored = storedState(state);
  const beforeHash = stored?.baseline?.before?.dhash;
  const known = (stored?.recurrenceOf ?? []).map((r) => ({ issueKey: r.issueKey, distance: r.distance, confirmed: true }));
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
      // No search ran: an empty list here does not mean the problem is new.
      searched: false,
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
      : Number(history?.hiddenCount) > 0
        ? // The history counts them (never names them): "none were found" would contradict the summary.
          "Earlier Done work items are on record for this spot, on work items you can't see, so none is listed."
        : 'No earlier Done work items with a similar photo were found.',
  };
}

async function explainVerdict(payload, inv) {
  const issueKey = issueKeyFrom(payload);
  const issue = await authorizeIssue(issueKey, inv);
  const live = await getState(issueKey);
  const { state, problem, audited } = await liveOrAudited(issueKey, live);
  if (problem) {
    // Nothing of a record that failed the seal is explained: the answer is why there is none, and what to do.
    const c = compactState(issueKey, null, problem);
    return { ...c, title: cleanUserText(issue.fields?.summary, 200) || null, verdict: null, narrative: [c.message, nextStep(c)], decisionRule: 'No result is reported.', forensics: [], questions: [], compared: null, reviewerChecklist: [] };
  }
  // The admin's settings: the photo-check limits the verdict used, and the Done gate's policy.
  const settings = await getSettings().catch(() => null);
  const view = explainVerdictView(issueKey, cleanStateText(withoutStaleVerdict(state)), { title: issue.fields?.summary ?? null, thresholds: forensicThresholds(settings) });
  if (verdictBeforeReopen(state)) view.narrative = [REOPENED_MESSAGE, ...view.narrative];
  if (!audited && 'gateOpen' in view) view.gateOpen = await doneGateOpen(issueKey, state, settings);
  return { ...view, ...(audited ? auditMarks(state) : {}) };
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
  if (!reviewerAccountId) throw new ActionError("Ghostline couldn't tell who is reviewing, so nothing was changed. Sign in as the reviewer and try again.");
  const issue = await authorizeIssue(issueKey, inv);
  // An audited Done work item from the review queue: the Done gate has nothing left to block.
  const closed = issue?.fields?.status?.statusCategory?.key === 'done';
  if (!(await canReview({ issueKey }))) {
    throw new ActionError(`You don't have permission to review ${issueKey}: reviews need the Administer Projects permission.`);
  }
  const state = await getState(issueKey);
  if (!state?.verdict) throw new ActionError(`Ghostline has no result on ${issueKey} to review yet.`);
  // The issue property is writable by anyone with Edit work items: only decide on a record the app wrote,
  // its verdict text included (the check applyReview makes).
  const problem = await recordProblem(issueKey, state, null, reviewSealMatches);
  if (problem === RECORD.UNCHECKED) {
    throw new ActionError(`Ghostline couldn't check its own record of ${issueKey} just now, so nothing was changed. Try again in a moment.`);
  }
  if (problem) {
    throw new ActionError(`The Ghostline record on ${issueKey} was changed outside Ghostline, so it can't be reviewed. Verify the fix again from the Ghostline panel first.`);
  }
  const current = settledStatus(state);
  if (OVERRIDE_STATUSES.has(current)) {
    const decided = current === STATUS.OVERRIDDEN_PASS ? 'approve' : 'reject';
    if (decided === decision) {
      return { ...(await withDoneGate(compactState(issueKey, state), issueKey, state)), decision, alreadyDecided: true, closed, message: `A reviewer already ${decided === 'approve' ? 'approved' : 'rejected'} this fix; nothing changed.` };
    }
    throw new ActionError(
      `A reviewer already ${decided === 'approve' ? 'approved' : 'rejected'} the fix on ${issueKey}. An agent can't overturn a reviewer's decision. Capture a new after photo to verify the fix again.`,
    );
  }
  if (current !== STATUS.UNCERTAIN) {
    throw new ActionError(
      `${issueKey} is not waiting for review (its result is ${current === STATUS.PASS ? 'Verified' : current === STATUS.FAIL ? 'Not fixed' : 'not settled yet'}). Only Needs review items can be decided. Capture a new after photo to verify the fix again.`,
    );
  }
  // The seal covers the status and the after photo, not the confidence: a number from 0 to 100, or nothing.
  const before = { priorStatus: current, priorConfidence: storedPercent(state.verdict?.confidence) ?? storedPercent(state.confidence) };
  const { status, doneBlocked = null } = await applyReview({ issueKey, decision, note, reviewerAccountId, strictSeparation: true });
  // The record applyReview just wrote, when the seal backs it; otherwise the sealed record from before
  // the decision with the status applyReview returned (never a record the seal does not back).
  const written = await getState(issueKey).catch(() => null);
  const after = written && !(await recordProblem(issueKey, written)) ? written : { ...state, status };
  return {
    ...(await withDoneGate(compactState(issueKey, after), issueKey, after)),
    decision,
    alreadyDecided: false,
    ...before,
    closed,
    doneBlocked,
    // applyReview records no calibration row for a verdict the AI never judged: the summary must not claim one.
    calibrated: !verdictNeverJudged(state.verdict),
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
        // Already Done (status category): the next step is "nothing to do", never "can be closed".
        // Only a known Done is passed, so an unknown status keeps the audit fallback in nextStep.
        const done = inv.issue?.fields?.status?.statusCategory?.key === 'done';
        const lines = issueSummary(done ? { ...result, closed: true } : result, { title }).split('\n');
        if (result.source === 'audit') lines.splice(1, 0, auditLine(result));
        return { ...result, title, summary: lines.slice(0, 5).join('\n'), links: linksFor(base, referencedKeys(result)) };
      }
      case 'decide-review': {
        const base = await resolveSiteBase(payload, inv.issue);
        const { priorStatus, priorConfidence, closed, doneBlocked, calibrated, ...rest } = result;
        return {
          ...rest,
          title,
          summary: decideReviewSummary(rest, { title, decision: result.decision, alreadyDecided: result.alreadyDecided, priorStatus, priorConfidence, closed: Boolean(closed), doneBlocked, calibrated: calibrated !== false }),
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
        // Nothing was searched and nothing is on record: say so, never "treat it as a first occurrence".
        const notSearched = result.searched === false && !result.recurrences?.length && !hasRepairHistory(result.history);
        return {
          ...result,
          title,
          summary: notSearched
            ? `${result.issueKey}: ${result.message}\nNext: open the Ghostline panel on ${result.issueKey} so it reads the before photo (attach one first if there is none), then ask again.`
            : recurrenceSummary(result.issueKey, result.recurrences ?? [], result.history ?? null),
          links: linksFor(base, [...referencedKeys(result), ...historyKeys]),
        };
      }
      case 'list-review-queue': {
        const base = await resolveSiteBase(payload);
        const notListed = result.notListed ?? [];
        return {
          ...result,
          summary: reviewQueueSummary(result.projectKey, result.items ?? [], notListed, result.count),
          links: linksFor(base, [...(result.items ?? []), ...notListed].map((i) => i.issueKey)),
        };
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
    return { error: err?.message ? String(err.message) : `Ghostline couldn't finish ${key}. Try again in a moment.` };
  }
};
