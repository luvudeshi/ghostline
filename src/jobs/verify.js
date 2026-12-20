// Verify job (queue QUEUES.VERIFY): decide whether the AFTER photo proves the fix.
//   state/baseline (baseline inline if missing) -> classify AFTER -> PhotoRefs -> other photos of the
//   project (reuse forensics) -> per-project calibration (threshold + reviewer exemplars) ->
//   resolution comment -> analyze.verifyFix -> issue property -> KVS index -> live effects.
// Invariant: the issue never stays in 'verifying'. Any failure ends in 'uncertain' with a reason, a
// missing AFTER photo restores the previous status, and the whole job runs under a deadline
// (VERIFY_BUDGET_MS) well inside the consumer timeout so the catch block always gets to run.
import { STATUS, VERDICT, ANSWER, MODELS, THRESHOLDS } from '../contracts.js';
import { getIssue, getState, setState } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos, toMeta } from '../pipeline/attachments.js';
import { verifyFix } from '../pipeline/analyze.js';
import { indexPhoto, listPhotoIndex, setJob, getJob, projectOf } from '../store/kvs.js';
import { createStageTimer, queueWaitMs, jobSummaryLine } from './timing.js';
import { isLivecheckIssue } from '../pipeline/livecheck.js';
import { settleUnchecked, unnameRestrictedMatches } from '../security/restricted.js';
import { saveCrops } from '../store/crops.js';
import { recordLiveVerdict } from '../store/guide.js';
import { calibration, recentReviews } from '../store/sql.js';
import { releaseVerifyLock } from '../store/verifyLock.js';
import { runBaseline, buildPhotoRef, mergePhotoRef, payloadOf, baselineNeedsAnalysis } from './baseline.js';
import { applyVerdictEffects, statusForVerdict } from './effects.js';
import { settledStatus, OVERRIDE_STATUSES, verdictUnfinished } from './status.js';
import { withDeadline } from '../pipeline/claude.js';
import { getSettings, modelForMode, forensicThresholds, incrementUsage, withUsageScope } from '../settings.js';
import { effectiveCalibration } from '../settingsCalibration.js';

const FIX_WORDS = /\b(fix(ed|es)?|repair(ed|s)?|replac(ed|e)|resolv(ed|e)|done|complete(d)?|clean(ed)?|sealed|patched|install(ed)?|tighten(ed)?|swapp?ed|restored|working|filled|painted|laid|grouted|taped|sanded)\b/i;
const errMsg = (e) => (e && e.message ? e.message : String(e));
const pickDefined = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/** Model for a mode, honouring Forge variable overrides. */
export function modelFor(mode) {
  const env = mode === 'audit' ? process.env.GHOSTLINE_MODEL_AUDIT : process.env.GHOSTLINE_MODEL_LIVE;
  if (typeof env === 'string' && env.trim()) return env.trim();
  return mode === 'audit' ? MODELS.AUDIT : MODELS.LIVE;
}

// ---------------------------------------------------------------------------------------------
// Resolution comment
// ---------------------------------------------------------------------------------------------

/** Flatten an ADF document (or plain string) to text. */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return node.attrs?.text || '';
  if (node.type === 'emoji') return node.attrs?.text || node.attrs?.shortName || '';
  const inner = adfToText(node.content || []);
  const block = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock', 'tableRow'].includes(node.type);
  return block ? `${inner}\n` : inner;
}

/** A comment that doubts or questions the fix rather than claiming it ("still not fixed", "is this done?"). */
const DOUBT = /(\?\s*$)|\b(not|no longer|never|still|isn't|isnt|wasn't|wasnt|hasn't|hasnt|didn't|didnt|doesn't|doesnt|won't|wont|can't|cant|again)\b/i;

/**
 * The technician's claim: the latest comment by the assignee; failing that, the latest comment that
 * claims a fix (fix-ish words, not a question or negation); else the latest human comment.
 * Ghostline's own comments are ignored, and so are restricted comments (role/group visibility, JSM
 * internal notes).
 */
export function pickResolutionComment(issue) {
  const comments = (issue?.fields?.comment?.comments || [])
    // Security review: only comments everyone who can see the work item can read. A role/group
    // restricted comment or a JSM internal note must never end up in the browse-readable issue
    // property, the panel, the review queue or Rovo answers.
    .filter((c) => !c?.visibility?.type && !c?.visibility?.value && c?.jsdPublic !== false)
    .map((c) => ({
      text: adfToText(c.body).trim(),
      author: c.author?.accountId || null,
      authorType: c.author?.accountType || null,
      created: c.created || '',
    }))
    .filter((c) => c.text && !/^ghostline:/i.test(c.text) && c.authorType !== 'app');
  if (!comments.length) return null;
  comments.sort((a, b) => String(a.created).localeCompare(String(b.created)));
  const newestFirst = [...comments].reverse();
  const assignee = issue?.fields?.assignee?.accountId || null;
  const pick =
    (assignee && newestFirst.find((c) => c.author === assignee)) ||
    newestFirst.find((c) => FIX_WORDS.test(c.text) && !DOUBT.test(c.text)) ||
    comments[comments.length - 1];
  return pick.text.slice(0, 2000);
}

// ---------------------------------------------------------------------------------------------
// Calibration
// ---------------------------------------------------------------------------------------------

/** Per-project threshold + recent reviewer corrections as few-shot exemplars; defaults if SQL fails. */
export async function loadCalibration(projectKey) {
  try {
    const [cal, reviews] = await Promise.all([calibration(projectKey), recentReviews(projectKey, 6)]);
    return {
      threshold: Number.isFinite(cal?.threshold) ? cal.threshold : THRESHOLDS.PASS_MIN_CONFIDENCE,
      exemplars: (reviews || []).map((r) => ({
        defectLabel: r.defectLabel || '',
        modelVerdict: r.modelVerdict,
        decision: r.decision,
        note: r.note || '',
      })),
    };
  } catch (e) {
    console.warn(`[ghostline] calibration unavailable for ${projectKey}: ${errMsg(e)}`);
    return { threshold: THRESHOLDS.PASS_MIN_CONFIDENCE, exemplars: [] };
  }
}

// ---------------------------------------------------------------------------------------------
// Verdict helpers
// ---------------------------------------------------------------------------------------------

/** Verdict recorded when verification could not complete. */
export function uncertainVerdict({ reason, after = null, resolutionComment = null }) {
  return {
    verdict: VERDICT.UNCERTAIN,
    confidence: 0,
    samePlace: ANSWER.UNCERTAIN,
    defectResolved: ANSWER.UNCERTAIN,
    claimSupported: ANSWER.UNCERTAIN,
    reasons: [reason],
    flags: [],
    afterRegionBox: null,
    remainingDefectBox: null,
    after,
    resolutionComment,
    model: 'none',
    createdAt: new Date().toISOString(),
    evidenceAttachmentId: null,
  };
}

/**
 * Panel capture details for the chosen after photo: the queue event wins, else the `capture`
 * record the panel stored on the issue property when it uploaded that photo (survives re-runs).
 */
export function captureInfoFor(afterId, event = {}, state = null) {
  const fromEvent = Number(event.alignmentScore);
  if (event.alignmentScore != null && Number.isFinite(fromEvent)) {
    return { alignmentScore: fromEvent, captureSource: event.captureSource ?? null };
  }
  const c = state?.capture;
  if (c && afterId != null && String(c.attachmentId) === String(afterId)) {
    const s = Number(c.alignmentScore);
    return { alignmentScore: c.alignmentScore != null && Number.isFinite(s) ? s : null, captureSource: c.source ?? null };
  }
  return { alignmentScore: null, captureSource: null };
}

function classifyAfter(issue, preferredAfterId) {
  return classifyPhotos({
    attachments: listImageAttachments(issue),
    reporterAccountId: issue?.fields?.reporter?.accountId ?? null,
    issueCreated: issue?.fields?.created ?? null,
    preferredAfterId: preferredAfterId ?? null,
  });
}

/** Wall-clock budget of one verification (the verify consumer is killed by Forge at 600s). */
export const VERIFY_BUDGET_MS = 480 * 1000;

// The rule lives with the other pure status helpers (jobs/status.js); exported here for its callers.
export { verdictUnfinished };

/** A stored verdict stamped with a model (not the job's error / no-key placeholder) for this AFTER photo. */
function modelVerdictFor(state, afterId) {
  const v = state?.verdict;
  if (!v?.verdict || !v.model || v.model === 'none') return null;
  if (state.status === STATUS.VERIFYING) return null;
  if (afterId == null || String(v.after?.attachmentId ?? '') !== String(afterId)) return null;
  return v;
}

/**
 * A stored verdict produced by a model (not an error / no-key placeholder) for this AFTER photo, whose
 * check finished: a verdict left unfinished by an outage is judged again, never reused.
 */
export function reusableVerdict(state, afterId) {
  const v = modelVerdictFor(state, afterId);
  if (!v || verdictUnfinished(v)) return null;
  return v;
}

export { baselineNeedsAnalysis };

/**
 * id -> the work item's own attachment with that id (as AttachmentMeta), or null. Ids in the stored
 * record are only trusted through this: the app downloads them, and the record is user-writable.
 */
export function attachedPhotoOf(issue) {
  const byId = new Map((Array.isArray(issue?.fields?.attachment) ? issue.fields.attachment : []).map((a) => [String(a?.id), a]));
  return (id) => (id != null && byId.has(String(id)) ? toMeta(byId.get(String(id))) : null);
}

/**
 * Verify the AFTER photo of an issue.
 *
 * Live mode owns the issue property: it moves `verifying` to the verdict's status. A reviewer
 * override is kept when the AFTER photo is the one the reviewer judged (no model call is made).
 *
 * Audit mode never changes the live state of the work item (status, verdict, labels, comments):
 * the verdict is returned for the audit_items row only. A stored model verdict for the same AFTER
 * photo is reused instead of paying for the model again.
 *
 * @param {{issueKey:string, afterAttachmentId?:string, mode?:'live'|'audit', auditRunId?:string,
 *          alignmentScore?:number, captureSource?:'camera'|'file'}} args
 * @returns {Promise<{ok:boolean, issueKey:string, mode:string, state?:object, verdict?:object, baseline?:object,
 *   recurrenceOf?:object[], effects?:object, skipped?:string, error?:string, reused?:boolean}>}
 */
export function runVerify(args = {}) {
  // Usage (model calls + the verification itself) is collected per invocation and written once.
  return withUsageScope(() => withDeadline(Date.now() + VERIFY_BUDGET_MS, () => verifyWithinBudget(args)));
}

/** Read the queued job record before it is overwritten with 'running' (null on any failure). */
async function readQueuedJob(issueKey) {
  try {
    return await getJob(issueKey);
  } catch {
    return null;
  }
}

/**
 * #457: looks up again the earlier matches stored as `unchecked` (their security level could not be
 * read when they were stored), so the card and the graph text can name the ones that turn out to be
 * unrestricted. Returns the state to write effects from: `state` itself, with only its `recurrenceOf`
 * replaced by the list as stored now. Whatever else changed on the record meanwhile (a new check that
 * began, a reviewer's decision) is left out, so the effects still describe this run's verdict. Never
 * throws, and makes no lookup when no stored match is unchecked: a failure leaves the entries
 * unchecked, and so unnamed.
 */
async function settleStoredMatches(issueKey, state) {
  try {
    const next = await settleUnchecked(issueKey, state?.recurrenceOf, async () => (await getState(issueKey))?.recurrenceOf);
    if (!next) return state;
    const written = await setState(issueKey, { recurrenceOf: next });
    return { ...state, recurrenceOf: written?.recurrenceOf ?? next };
  } catch (e) {
    console.warn(`[ghostline] verify ${issueKey}: the re-check of unchecked matches failed: ${errMsg(e)}`);
    return state;
  }
}

/** Verdict field of the summary line: the verdict, the skip reason, or ERROR. */
function summaryVerdict(result) {
  if (result?.skipped) return `SKIPPED:${result.skipped}`;
  if (result?.verdict?.verdict) return result.ok ? result.verdict.verdict : `ERROR:${result.verdict.verdict}`;
  return result?.ok ? '-' : 'ERROR';
}

/** Runs one verification and writes its `[ghostline] verify` timing line (#78), success or failure. */
async function verifyWithinBudget(args = {}) {
  const timing = { timer: createStageTimer(), queueWait: null, startedAt: Date.now() };
  const mode = args.mode === 'audit' ? 'audit' : 'live';
  let result;
  try {
    result = await verifyStages(args, timing);
    return result;
  } finally {
    console.info(
      jobSummaryLine({
        kind: 'verify',
        issueKey: args.issueKey,
        mode,
        queueWait: timing.queueWait,
        totalMs: Date.now() - timing.startedAt,
        stages: timing.timer.summary(),
        verdict: summaryVerdict(result),
        conf: result?.verdict?.confidence,
      })
    );
  }
}

async function verifyStages({ issueKey, afterAttachmentId, mode = 'live', auditRunId, alignmentScore, captureSource, lock } = {}, timing) {
  mode = mode === 'audit' ? 'audit' : 'live';
  if (!issueKey) return { ok: false, issueKey, mode, error: 'issueKey is required' };
  const live = mode === 'live';
  const startedAt = timing.startedAt; // usage counter: time to verdict
  // Only live runs have a queued job record; audit items run inside the audit job.
  if (live) timing.queueWait = queueWaitMs(await readQueuedJob(issueKey), startedAt);
  // Audit runs never touch the work item's live job record (the panel and the Done gate read it).
  // Writes are chained so a late stage update can never overwrite the final 'done'/'error'.
  const startedIso = new Date(startedAt).toISOString();
  let jobChain = Promise.resolve();
  // Once 'done'/'error' is written, late stage updates (e.g. a model call still settling after an
  // early exit) are dropped instead of putting a finished job back to 'running'.
  let jobFinished = false;
  const job = (state, error, extra = {}) => {
    if (extra.stage && !jobFinished) timing.timer.mark(extra.stage);
    if (!live) return Promise.resolve();
    if (jobFinished && state === 'running') return jobChain;
    if (state === 'done' || state === 'error') jobFinished = true;
    jobChain = jobChain
      .then(() => setJob(issueKey, { kind: 'verify', state, startedAt: startedIso, ...extra, ...(error ? { error } : {}) }))
      .catch(() => {});
    return jobChain;
  };
  // Live progress for the panel: the stage now running and the answers known so far.
  timing.timer.mark('load');
  const onProgress = live ? (stage, partial) => void (jobFinished ? null : job('running', null, { stage, partial })) : null;
  // The enqueue lock the request that queued this job took (src/store/verifyLock.js) is let go as soon
  // as the verdict is settled, not when the slow post-verdict effects end: the panel shows the verdict
  // and 'Verify fix again' from then on, and that click must queue a new check, not be answered
  // alreadyQueued. Token-checked (a lock a newer request took is never deleted); verifyJob's finally
  // still releases it when the job ends some other way.
  let lockReleased = false;
  const releaseLock = async () => {
    if (!live || lockReleased || !lock?.token) return;
    lockReleased = true;
    await releaseVerifyLock(issueKey, afterAttachmentId, lock);
  };
  await job('running');

  let afterRef = null;
  let resolutionComment = null;
  try {
    const issue = await getIssue(issueKey);
    if (!issue) throw new Error(`Work item ${issueKey} was not found or the app cannot see it`);
    const projectKey = issue.fields?.project?.key || projectOf(issueKey);
    resolutionComment = pickResolutionComment(issue);

    let state = await getState(issueKey);
    const prior = settledStatus(state);
    // The stored record is user-writable (any editor can rewrite the issue property): a BEFORE photo is
    // only used while it is still attached to this work item, and its details come from that attachment.
    const attachedHere = attachedPhotoOf(issue);

    // 1. Baseline (inline when the trigger/panel path never produced one, when it was stored while the
    //    vision model was unavailable, or when its photo is not attached here). The AFTER photo is downloaded meanwhile.
    let afterPrefetch = null;
    let beforePhoto = null;
    const storedBeforeId = state?.baseline?.before?.attachmentId;
    if (!storedBeforeId || !attachedHere(storedBeforeId) || baselineNeedsAnalysis(state.baseline)) {
      const candidate = classifyAfter(issue, afterAttachmentId).after;
      if (candidate) {
        afterPrefetch = { id: String(candidate.id), promise: buildPhotoRef(candidate) };
        afterPrefetch.promise.catch(() => {}); // awaited (and its error surfaced) below, if used
      }
      await job('running', null, { stage: 'baseline', partial: {} });
      // recordJob: false keeps this job's live { kind:'verify', stage:'baseline' } record (the panel's
      // progress rows and the duplicate-upload check read it); audit runs write no job record at all.
      const b = await runBaseline({ issueKey, issue, mode, force: Boolean(state?.baseline?.before?.attachmentId), recordJob: false });
      if (!b.ok) throw new Error(`Baseline failed: ${b.error}`);
      state = b.state || (await getState(issueKey));
      beforePhoto = b.beforePhoto || null;
      await job('running', null, { stage: 'forensics', partial: {} });
    }
    const beforeAttachment = attachedHere(state?.baseline?.before?.attachmentId);
    const baseline = beforeAttachment ? state.baseline : null;
    if (!baseline?.before?.attachmentId) {
      const verdict = uncertainVerdict({ reason: 'This work item has no before photo, so there is nothing to compare the fix against.', resolutionComment });
      if (!live) return { ok: false, issueKey, mode, auditRunId, verdict, skipped: 'no-before-photo', error: 'This work item has no before photo' };
      const next = await setState(issueKey, { status: STATUS.UNCERTAIN, confidence: 0, verdict, review: null });
      const effects = await applyVerdictEffects(issueKey, next);
      await job('done');
      await releaseLock();
      return { ok: true, issueKey, mode, state: next, verdict, effects, skipped: 'no-before-photo' };
    }

    // 2. AFTER photo. A requested attachment that is gone is not silently swapped for another one.
    const { after } = classifyAfter(issue, afterAttachmentId);
    const requestedMissing = afterAttachmentId != null && after && String(after.id) !== String(afterAttachmentId);
    if (!after || requestedMissing || String(after.id) === String(baseline.before.attachmentId)) {
      const error = requestedMissing
        ? 'The chosen after photo is no longer attached to this work item'
        : 'This work item has no after photo yet';
      // queueVerify already moved the status to 'verifying': put the settled status back.
      if (live && state?.status === STATUS.VERIFYING) state = await setState(issueKey, { status: prior, priorStatus: null });
      await job('error', error);
      await releaseLock();
      return { ok: false, issueKey, mode, state, skipped: 'no-after-photo', error };
    }

    // 2b. Nothing new to judge.
    // A reviewer's decision stands even over a check an outage left unfinished (that is often why it
    // reached a reviewer); only a finished model verdict is reused by an audit.
    const reviewed = modelVerdictFor({ ...state, status: prior }, after.id);
    const stored = reusableVerdict({ ...state, status: prior }, after.id);
    if (live && reviewed && OVERRIDE_STATUSES.has(prior)) {
      // A reviewer already decided on exactly this photo: their decision stands.
      if (state.status !== prior) state = await setState(issueKey, { status: prior, priorStatus: null });
      await job('done');
      await releaseLock();
      return { ok: true, issueKey, mode, state, verdict: state.verdict, baseline: state.baseline, recurrenceOf: state.recurrenceOf || [], skipped: 'reviewer-decided' };
    }
    if (!live && stored) {
      return { ok: true, issueKey, mode, auditRunId, state, verdict: stored, baseline, recurrenceOf: state.recurrenceOf || [], reused: true };
    }

    if (live && state?.status !== STATUS.VERIFYING) {
      state = await setState(issueKey, { status: STATUS.VERIFYING, priorStatus: prior, verifyingAfterId: String(after.id) });
    }

    // 3. Deterministic inputs.
    const capture = afterAttachmentId != null && String(after.id) !== String(afterAttachmentId)
      ? { alignmentScore: null, captureSource: null }
      : captureInfoFor(after.id, { alignmentScore, captureSource }, state);
    const beforeMeta = {
      id: beforeAttachment.id,
      filename: beforeAttachment.filename,
      mimeType: beforeAttachment.mimeType,
      created: beforeAttachment.created,
      authorAccountId: beforeAttachment.authorAccountId,
    };
    // Everything independent runs at once: both photos, the project's photo index, calibration, settings.
    const reuseBefore = beforePhoto?.image && String(beforePhoto.ref?.attachmentId) === String(baseline.before.attachmentId);
    const [builtAfter, builtBefore, index, cal, settings] = await Promise.all([
      afterPrefetch && afterPrefetch.id === String(after.id) ? afterPrefetch.promise : buildPhotoRef(after),
      // A failed BEFORE download is not fatal here: verifyFix retries it and reports an unreadable photo.
      reuseBefore ? beforePhoto : buildPhotoRef(beforeMeta).catch(() => null),
      listPhotoIndex(projectKey).catch((e) => {
        console.warn(`[ghostline] photo index unavailable: ${errMsg(e)}`);
        return [];
      }),
      // Admin settings (PASS minimum, calibration resets) first; plain SQL calibration as fallback.
      effectiveCalibration(projectKey).catch(() => loadCalibration(projectKey)),
      getSettings().catch(() => null),
    ]);
    afterRef = builtAfter.ref;
    // The stored BEFORE ref keeps its fields; size and hash come from the pixels actually analysed, and
    // the file's name, type, date and author from the attachment itself (the stored record is user-writable).
    const attachmentFacts = pickDefined({ filename: beforeMeta.filename, mimeType: beforeMeta.mimeType, created: beforeMeta.created, authorAccountId: beforeMeta.authorAccountId });
    const beforeRef = builtBefore?.image
      ? { ...builtBefore.ref, ...pickDefined(baseline.before), ...attachmentFacts, analysedSize: builtBefore.ref.analysedSize, dhash: builtBefore.ref.dhash }
      : baseline.before;
    // "What the AI saw": the compared crops are stored (small) while the model calls run.
    let cropsSaved = null;
    const onCrops = live
      ? (crops) => {
          cropsSaved = saveCrops(issueKey, after.id, crops).catch((e) => console.warn(`[ghostline] could not store the compared crops of ${issueKey}: ${errMsg(e)}`));
        }
      : null;
    // Earlier work items this one is a recurrence of photograph the same asset from the same viewpoint
    // on purpose: forensics tolerates a merely similar photo there (`recurrence: true`), but a
    // near-identical copy of their AFTER photo is still a reused photo (hard FAIL).
    const recurrenceKeys = new Set((state?.recurrenceOf || []).map((r) => (typeof r === 'string' ? r : r?.issueKey)).filter(Boolean));
    const otherPhotos = index
      .filter((p) => p.issueKey !== issueKey && p.dhash)
      .map(({ issueKey: k, attachmentId, dhash, created }) => ({ issueKey: k, attachmentId, dhash, created, ...(recurrenceKeys.has(k) ? { recurrence: true } : {}) }));

    // 4. Forensics + vision.
    let verdict = await verifyFix({
      issue,
      baseline,
      beforeMeta,
      afterMeta: after,
      resolutionComment,
      otherPhotos,
      calibration: cal,
      model: await modelForMode(mode, modelFor), // admin setting > Forge variable > default
      ...(settings ? { thresholds: forensicThresholds(settings) } : {}),
      beforeRef,
      ...(builtBefore?.image ? { beforeImage: builtBefore.image } : {}),
      afterRef,
      afterImage: builtAfter.image,
      alignmentScore: capture.alignmentScore,
      captureSource: capture.captureSource,
      ...(onProgress ? { onProgress } : {}),
      ...(onCrops ? { onCrops } : {}),
    });
    if (cropsSaved) await cropsSaved; // never rejects; usually long done (it ran during the model calls)
    if (!verdict || typeof verdict !== 'object' || !verdict.verdict) throw new Error('Verification returned no verdict');
    verdict = {
      ...verdict,
      after: mergePhotoRef(afterRef, verdict.after),
      resolutionComment: verdict.resolutionComment ?? resolutionComment,
      evidenceAttachmentId: verdict.evidenceAttachmentId ?? null,
      createdAt: verdict.createdAt || new Date().toISOString(),
    };
    // #448: a matched work item behind an issue security level this one doesn't share is not named in the
    // verdict's text. The record, the evidence comment and the evidence card are read by everyone who can
    // see this work item, and they are built from that text. The flag keeps the key in `sources`.
    verdict = await unnameRestrictedMatches(issueKey, verdict, otherPhotos.map((p) => p.issueKey));
    const status = statusForVerdict(verdict.verdict);

    // 5. Persist (live only). The photo index always learns the AFTER photo's hash; its status is the
    //    live one when the work item has a decided verdict, else the audit's.
    let latencyMs = null;
    if (live) {
      // review: null — a reviewer decision belongs to the verdict it overrode; a new verdict clears it
      // (setState shallow-merges, so an omitted key would carry the old review forward).
      state = await setState(issueKey, { status, confidence: Number.isFinite(verdict.confidence) ? verdict.confidence : null, verdict, priorStatus: null, review: null });
      // The verdict is settled: release the panel now. The evidence card render/upload, comment,
      // labels and Teamwork Graph publish below take seconds and never change the status (the Done
      // gate reads the status, already final here). applyVerdictEffects never throws.
      latencyMs = Date.now() - startedAt;
      await job('done');
      await releaseLock();
      // The audit page's getting-started guide: "Verify a fix live" is done once a live check gave a verdict
      // (not when an after photo is merely attached). Live-check work items (tools/live-check) don't count.
      // Never throws.
      if (!isLivecheckIssue(issue)) await recordLiveVerdict({ projectKey, issueKey, verdict: verdict.verdict, at: verdict.createdAt });
    }
    const liveStatus = settledStatus(state);
    const indexStatus = live || [STATUS.NONE, STATUS.BASELINED].includes(liveStatus) ? status : liveStatus;
    // Live-check work items (tools/live-check) are checked against the index but never added to it.
    if (!isLivecheckIssue(issue)) {
      await indexPhoto({
        projectKey,
        issueKey,
        attachmentId: verdict.after.attachmentId,
        role: 'after',
        dhash: verdict.after.dhash,
        status: indexStatus,
        created: verdict.after.created,
      }).catch((e) => console.warn(`[ghostline] could not index after photo of ${issueKey}: ${errMsg(e)}`));
    }

    // 6. Visible effects (live only).
    let effects = null;
    if (live) {
      timing.timer.mark('effects');
      // #457: an earlier match whose security level could not be read when it was stored (`unchecked`)
      // is looked up again, before the evidence card and the graph text are written. Never throws.
      state = await settleStoredMatches(issueKey, state);
      effects = await applyVerdictEffects(issueKey, state, {
        summary: issue?.fields?.summary ?? null,
        issueTypeId: issue?.fields?.issuetype?.id ?? null,
        attachmentIds: (issue?.fields?.attachment ?? []).map((a) => String(a?.id)),
      });
      if (effects?.evidenceAttachmentId) {
        state = { ...state, verdict: { ...state.verdict, evidenceAttachmentId: effects.evidenceAttachmentId } };
      }
    }

    // Live verifications feed "verifications" and "time to verdict" (verdict stored, effects excluded);
    // retro-audit items are counted separately so a bulk audit does not inflate the technician-facing
    // numbers. Never throws.
    await incrementUsage(live ? { verifications: 1, latencyMs: latencyMs ?? Date.now() - startedAt } : { auditItems: 1 });
    return {
      ok: true,
      issueKey,
      mode,
      auditRunId,
      state,
      verdict: live ? state.verdict : verdict,
      baseline: state?.baseline ?? baseline,
      recurrenceOf: state?.recurrenceOf || [],
      effects,
    };
  } catch (e) {
    const error = errMsg(e);
    console.error(`[ghostline] verify failed for ${issueKey}: ${error}`);
    await job('error', error);
    // A 0-byte / truncated photo (photoSource 'Unreadable photo: ...', also via "Baseline failed: ...")
    // gets a reason the technician can act on.
    const unreadable = /Unreadable photo: .*/.exec(error)?.[0];
    const reason = unreadable
      ? `${unreadable.replace(/\.$/, '')}. Upload a JPEG or PNG photo and verify the fix again.`
      : `Automatic verification failed (${error}). A reviewer needs to check this fix.`;
    const verdict = uncertainVerdict({ reason, after: afterRef, resolutionComment });
    let state = null;
    if (live) {
      try {
        state = await setState(issueKey, { status: STATUS.UNCERTAIN, confidence: 0, verdict, priorStatus: null, review: null });
      } catch (e2) {
        console.error(`[ghostline] could not record uncertain state for ${issueKey}: ${errMsg(e2)}`);
      }
    }
    // After the uncertain status above, so a new request cannot be overwritten by it.
    await releaseLock();
    return { ok: false, issueKey, mode, auditRunId, error, state, verdict };
  }
}

/** Queue consumer. Never throws (a retry would repeat paid model calls); failures are in the job record. */
export const verifyJob = async (event) => {
  const { issueKey, afterAttachmentId, mode, auditRunId, alignmentScore, captureSource, lock } = payloadOf(event);
  try {
    return await runVerify({ issueKey, afterAttachmentId, mode, auditRunId, alignmentScore, captureSource, lock });
  } finally {
    // Backstop: runVerify lets go of the enqueue lock once the verdict is settled; whatever path skipped
    // that, the job is over now (token-checked, so a lock a newer request took stays).
    if (lock?.token) await releaseVerifyLock(issueKey, afterAttachmentId, lock);
  }
};
