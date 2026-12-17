// Verify job (queue QUEUES.VERIFY): decide whether the AFTER photo proves the fix.
//   state/baseline (baseline inline if missing) -> classify AFTER -> PhotoRefs -> other photos of the
//   project (reuse forensics) -> per-project calibration (threshold + reviewer exemplars) ->
//   resolution comment -> analyze.verifyFix -> issue property -> KVS index -> live effects.
// Invariant: the issue never stays in 'verifying'. Any failure ends in 'uncertain' with a reason.
import { STATUS, VERDICT, ANSWER, MODELS, THRESHOLDS } from '../contracts.js';
import { getIssue, getState, setState } from '../pipeline/jira.js';
import { listImageAttachments, classifyPhotos } from '../pipeline/attachments.js';
import { verifyFix } from '../pipeline/analyze.js';
import { indexPhoto, listPhotoIndex, setJob, projectOf } from '../store/kvs.js';
import { calibration, recentReviews } from '../store/sql.js';
import { runBaseline, buildPhotoRef, mergePhotoRef, payloadOf } from './baseline.js';
import { applyVerdictEffects, statusForVerdict } from './effects.js';
import { getSettings, modelForMode, forensicThresholds, incrementUsage } from '../settings.js';
import { effectiveCalibration } from '../settingsCalibration.js';

const OVERRIDES = new Set([STATUS.OVERRIDDEN_PASS, STATUS.OVERRIDDEN_FAIL]);
const FIX_WORDS = /\b(fix(ed|es)?|repair(ed|s)?|replac(ed|e)|resolv(ed|e)|done|complete(d)?|clean(ed)?|sealed|patched|install(ed)?|tighten(ed)?|swapp?ed|restored|working)\b/i;
const errMsg = (e) => (e && e.message ? e.message : String(e));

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

/**
 * The technician's claim: latest comment by the assignee or containing fix-ish words, else the
 * latest human comment. Ghostline's own comments are ignored.
 */
export function pickResolutionComment(issue) {
  const comments = (issue?.fields?.comment?.comments || [])
    .map((c) => ({
      text: adfToText(c.body).trim(),
      author: c.author?.accountId || null,
      authorType: c.author?.accountType || null,
      created: c.created || '',
    }))
    .filter((c) => c.text && !/^ghostline:/i.test(c.text) && c.authorType !== 'app');
  if (!comments.length) return null;
  comments.sort((a, b) => String(a.created).localeCompare(String(b.created)));
  const assignee = issue?.fields?.assignee?.accountId || null;
  const pick =
    [...comments].reverse().find((c) => (assignee && c.author === assignee) || FIX_WORDS.test(c.text)) || comments[comments.length - 1];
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

/**
 * Verify the AFTER photo of an issue.
 * @param {{issueKey:string, afterAttachmentId?:string, mode?:'live'|'audit', auditRunId?:string,
 *          alignmentScore?:number, captureSource?:'camera'|'file'}} args
 * @returns {Promise<{ok:boolean, issueKey:string, mode:string, state?:object, verdict?:object, baseline?:object,
 *   recurrenceOf?:object[], effects?:object, skipped?:string, error?:string}>}
 */
export async function runVerify({ issueKey, afterAttachmentId, mode = 'live', auditRunId, alignmentScore, captureSource } = {}) {
  mode = mode === 'audit' ? 'audit' : 'live';
  if (!issueKey) return { ok: false, issueKey, mode, error: 'issueKey is required' };
  const startedAt = Date.now(); // usage counter: time to verdict
  const job = (state, error) => setJob(issueKey, { kind: 'verify', state, ...(error ? { error } : {}) }).catch(() => {});
  await job('running');

  let afterRef = null;
  let resolutionComment = null;
  let preserveStatus = false;
  try {
    const issue = await getIssue(issueKey);
    if (!issue) throw new Error(`Work item ${issueKey} was not found or the app cannot see it`);
    const projectKey = issue.fields?.project?.key || projectOf(issueKey);
    resolutionComment = pickResolutionComment(issue);

    let state = await getState(issueKey);
    preserveStatus = mode === 'audit' && OVERRIDES.has(state?.status);

    // 1. Baseline (inline when the trigger/panel path never produced one).
    if (!state?.baseline?.before?.attachmentId) {
      const b = await runBaseline({ issueKey, issue, mode });
      if (!b.ok) throw new Error(`Baseline failed: ${b.error}`);
      state = b.state || (await getState(issueKey));
      await job('running');
    }
    const baseline = state?.baseline;
    if (!baseline?.before?.attachmentId) {
      const verdict = uncertainVerdict({ reason: 'No BEFORE photo was found on this work item, so there is nothing to compare the fix against.', resolutionComment });
      const next = preserveStatus ? state : await setState(issueKey, { status: STATUS.UNCERTAIN, confidence: 0, verdict });
      const effects = mode === 'live' && !preserveStatus ? await applyVerdictEffects(issueKey, next) : null;
      await job('done');
      return { ok: true, issueKey, mode, state: next, verdict, effects, skipped: 'no-before-photo' };
    }

    // 2. AFTER photo.
    const { after } = classifyAfter(issue, afterAttachmentId);
    if (!after || String(after.id) === String(baseline.before.attachmentId)) {
      await job('error', 'No AFTER photo found on this work item');
      return { ok: false, issueKey, mode, state, skipped: 'no-after-photo', error: 'No AFTER photo found on this work item' };
    }

    if (!preserveStatus) {
      state = await setState(issueKey, { status: STATUS.VERIFYING });
    }

    // 3. Deterministic inputs.
    const capture = afterAttachmentId != null && String(after.id) !== String(afterAttachmentId)
      ? { alignmentScore: null, captureSource: null }
      : captureInfoFor(after.id, { alignmentScore, captureSource }, state);
    const builtAfter = await buildPhotoRef(after);
    afterRef = builtAfter.ref;
    const beforeMeta = {
      id: baseline.before.attachmentId,
      filename: baseline.before.filename,
      mimeType: baseline.before.mimeType,
      created: baseline.before.created,
      authorAccountId: baseline.before.authorAccountId,
    };
    const [index, cal] = await Promise.all([
      listPhotoIndex(projectKey).catch((e) => {
        console.warn(`[ghostline] photo index unavailable: ${errMsg(e)}`);
        return [];
      }),
      // Admin settings (PASS minimum, calibration resets) first; plain SQL calibration as fallback.
      effectiveCalibration(projectKey).catch(() => loadCalibration(projectKey)),
    ]);
    const settings = await getSettings().catch(() => null);
    const otherPhotos = index
      .filter((p) => p.issueKey !== issueKey && p.dhash)
      .map(({ issueKey: k, attachmentId, dhash }) => ({ issueKey: k, attachmentId, dhash }));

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
      beforeRef: baseline.before,
      afterRef,
      afterImage: builtAfter.image,
      alignmentScore: capture.alignmentScore,
      captureSource: capture.captureSource,
    });
    if (!verdict || typeof verdict !== 'object' || !verdict.verdict) throw new Error('Verification returned no verdict');
    verdict = {
      ...verdict,
      after: mergePhotoRef(afterRef, verdict.after),
      resolutionComment: verdict.resolutionComment ?? resolutionComment,
      evidenceAttachmentId: verdict.evidenceAttachmentId ?? null,
      createdAt: verdict.createdAt || new Date().toISOString(),
    };
    const status = statusForVerdict(verdict.verdict);

    // 5. Persist.
    const patch = preserveStatus ? { verdict } : { status, confidence: Number.isFinite(verdict.confidence) ? verdict.confidence : null, verdict };
    state = await setState(issueKey, patch);
    await indexPhoto({
      projectKey,
      issueKey,
      attachmentId: verdict.after.attachmentId,
      role: 'after',
      dhash: verdict.after.dhash,
      status: preserveStatus ? state.status : status,
    }).catch((e) => console.warn(`[ghostline] could not index after photo of ${issueKey}: ${errMsg(e)}`));

    // 6. Visible effects (live only).
    let effects = null;
    if (mode === 'live') {
      effects = await applyVerdictEffects(issueKey, state);
      if (effects?.evidenceAttachmentId) {
        state = { ...state, verdict: { ...state.verdict, evidenceAttachmentId: effects.evidenceAttachmentId } };
      }
    }

    await job('done');
    await incrementUsage({ verifications: 1, latencyMs: Date.now() - startedAt }); // never throws
    return { ok: true, issueKey, mode, auditRunId, state, verdict: state.verdict, baseline: state.baseline, recurrenceOf: state.recurrenceOf || [], effects };
  } catch (e) {
    const error = errMsg(e);
    console.error(`[ghostline] verify failed for ${issueKey}: ${error}`);
    await job('error', error);
    const verdict = uncertainVerdict({ reason: `Automatic verification failed (${error}). A reviewer needs to check this fix.`, after: afterRef, resolutionComment });
    let state = null;
    if (!preserveStatus) {
      try {
        state = await setState(issueKey, { status: STATUS.UNCERTAIN, confidence: 0, verdict });
      } catch (e2) {
        console.error(`[ghostline] could not record uncertain state for ${issueKey}: ${errMsg(e2)}`);
      }
    }
    return { ok: false, issueKey, mode, auditRunId, error, state, verdict };
  }
}

/** Queue consumer. Never throws (a retry would repeat paid model calls); failures are in the job record. */
export const verifyJob = async (event) => {
  const { issueKey, afterAttachmentId, mode, auditRunId, alignmentScore, captureSource } = payloadOf(event);
  return runVerify({ issueKey, afterAttachmentId, mode, auditRunId, alignmentScore, captureSource });
};
