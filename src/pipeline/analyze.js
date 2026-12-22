/**
 * Ghostline analysis orchestration.
 *
 *   analyzeBaseline: BEFORE photo -> defect label, box and scene description (Claude vision).
 *   verifyFix:       AFTER photo  -> deterministic forensics, then
 *                    same place? (full pair) -> localize -> crop both -> fixed? (crops)
 *                    -> matches the claim? -> verdict combiner.
 *
 * All network access goes through sibling modules (attachments / claude) so tests can mock it.
 * Both entry points degrade instead of failing when there is no API key or Claude is down:
 * the verdict becomes `uncertain` with the reason "AI analysis unavailable".
 */
import { ANSWER, THRESHOLDS, VERDICT } from '../contracts.js';
import { normalize, crop, toBase64, clampBox, scaleBox, cropBoxToImage } from './image.js';
import { dhash } from './hash.js';
import { readExif } from './exif.js';
import { runForensics } from './forensics.js';
import { downloadAttachmentDecodable } from './photoSource.js';
import { callClaude, hasApiKey, resolveModel, ClaudeUnavailableError } from './claude.js';
import { baselinePrompt, pairPrompt, cropComparePrompt, claimPrompt } from './prompts.js';
import { combine, DECISIVE_NO_CONFIDENCE } from './verdict.js';
import { gpsDistance } from '../privacy/minimize.js';
import { BUDGET_PAUSED_REASON } from './budget.js';

export const AI_UNAVAILABLE = 'AI analysis unavailable';
export const NO_RESOLUTION_COMMENT = 'no resolution comment';
/** Lead reason of a verdict the model could not give because the Anthropic key was rate limited (HTTP 429). */
export const RATE_LIMITED_REASON = 'Anthropic is rate limiting this key, try again in a minute';
/** Statuses that mean "too busy right now" rather than "broken": 429 rate limit, 529 overloaded. */
export const RATE_LIMIT_STATUSES = Object.freeze([429, 529]);

/** Output budgets (adaptive thinking shares max_tokens; callClaude doubles once on truncation). */
const TOKENS = { baseline: 8000, pair: 8000, compare: 8000, claim: 6000 };
/**
 * Reasoning effort per model step: the one place to trade latency for depth. The zoomed "fixed?"
 * comparison, the one-off baseline and same-place keep 'high': same-place is the decisive check
 * against an after photo taken somewhere else (the fraud case), and 'medium' there has not been
 * measured against the live model. The claim check runs at 'medium' (concurrently with the compare,
 * so it is off the critical path).
 */
export const EFFORT = Object.freeze({ baseline: 'high', pair: 'high', compare: 'high', claim: 'medium' });
/** Long edge of the full photos sent to the same-place step: landmarks need no more detail. */
export const PAIR_EDGE = 1024;
const CROP_SIZE = 768;
const CROP_PAD = 0.25;

/** Verify stages reported through `onProgress` (the job writes them to the KVS job record). */
export const VERIFY_STAGES = Object.freeze(['forensics', 'baseline', 'same-place', 'fixed', 'claim', 'deciding']);
const SNIPPET_CHARS = 160;
const snippet = (s) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, SNIPPET_CHARS) : undefined);

/** Shrinks a normalised image to `maxEdge` for a model call; returns it unchanged when already small. */
async function downsizeFor(image, maxEdge) {
  if (Math.max(image.width, image.height) <= maxEdge) return image;
  try {
    return await normalize(image.buffer, { maxEdge });
  } catch {
    return image; // the full-size image is still a valid input
  }
}

// ---------------------------------------------------------------------------------------------
// Small pure helpers (exported for tests and reuse by jobs)
// ---------------------------------------------------------------------------------------------

/** Plain text from a Jira field that may be a string or an ADF document. */
export function adfToText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (typeof node !== 'object') return String(node);
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return node.attrs?.text || '';
  if (node.type === 'emoji') return node.attrs?.text || node.attrs?.shortName || '';
  const inner = adfToText(node.content || []);
  const block = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock', 'tableRow', 'panel'].includes(node.type);
  return block ? `${inner}\n` : inner;
}

/** Centre region used when the defect was never localised on the BEFORE photo. */
export function centerBox(width, height, fraction = 0.6) {
  const mx = (width * (1 - fraction)) / 2;
  const my = (height * (1 - fraction)) / 2;
  return { x1: Math.round(mx), y1: Math.round(my), x2: Math.round(width - mx), y2: Math.round(height - my) };
}

/** Region covered by a crop() result, in source-image pixels. */
export function cropRegion(c) {
  if (!c || !c.offset || !c.scale) return null;
  return cropBoxToImage({ x1: 0, y1: 0, x2: c.width, y2: c.height }, c);
}

/**
 * Map a box the model returned in crop coordinates back to the full image the crop came from.
 * Returns null for missing or degenerate boxes.
 */
export function mapCropBoxToImage(box, c, imageSize) {
  if (!box || !c) return null;
  const inCrop = clampBox(box, c.width, c.height);
  if (!inCrop) return null;
  return clampBox(cropBoxToImage(inCrop, c), imageSize.width, imageSize.height);
}

function nowIso() {
  return new Date().toISOString();
}

function errMessage(err) {
  return (err && (err.message || String(err))) || 'unknown error';
}

function issueFields(issue) {
  const f = issue?.fields || {};
  return {
    summary: typeof f.summary === 'string' ? f.summary : '',
    description: adfToText(f.description).trim(),
    created: f.created || null,
  };
}

// ---------------------------------------------------------------------------------------------
// Photo loading
// ---------------------------------------------------------------------------------------------

/**
 * Download an attachment, read its EXIF, normalise it (upright JPEG, long edge <= MAX_IMAGE_EDGE)
 * and hash the normalised pixels. Returns the PhotoRef plus the normalised image for the model.
 * @param {object} meta AttachmentMeta or PhotoRef ({ id | attachmentId, filename, mimeType, created, authorAccountId })
 */
export async function loadPhoto(meta) {
  if (!meta) throw new Error('no photo');
  const attachmentId = String(meta.attachmentId ?? meta.id ?? '');
  if (!attachmentId) throw new Error('photo has no attachment id');
  // HEIC/WebP or oversized originals are analysed from Jira's rendered thumbnail; EXIF still comes
  // from the original bytes (photoSource.js).
  const src = await downloadAttachmentDecodable({ ...meta, id: attachmentId }, { decode: (buf) => normalize(buf) });
  const image = src.decoded;
  const exif = await readExif(src.exifBytes).catch(() => ({ capturedAt: null, gps: null, make: null, model: null }));
  const hash = await dhash(image.buffer);
  const ref = {
    attachmentId,
    filename: meta.filename || '',
    mimeType: meta.mimeType || 'image/jpeg',
    created: meta.created || null,
    authorAccountId: meta.authorAccountId || null,
    capturedAt: exif?.capturedAt ?? null,
    capturedAtZoned: Boolean(exif?.capturedAtZoned),
    gps: exif?.gps ?? null,
    dhash: hash,
    analysedSize: { width: image.width, height: image.height },
  };
  return { ref, image };
}

/**
 * Use a photo the caller already loaded (jobs build PhotoRefs for indexing) or load it now.
 * A precomputed image is only reused together with its ref, so boxes and hashes stay consistent.
 */
async function obtainPhoto(meta, ref, image) {
  if (ref && image && image.buffer && image.width && image.height) return { ref, image };
  const loaded = await loadPhoto(meta || ref);
  return ref ? { ref: { ...loaded.ref, ...pickDefined(ref), analysedSize: loaded.ref.analysedSize, dhash: loaded.ref.dhash }, image: loaded.image } : loaded;
}

function pickDefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}

function refFromMeta(meta) {
  return {
    attachmentId: String(meta?.attachmentId ?? meta?.id ?? ''),
    filename: meta?.filename || '',
    mimeType: meta?.mimeType || '',
    created: meta?.created || null,
    authorAccountId: meta?.authorAccountId || null,
    capturedAt: null,
    gps: null,
    dhash: '',
    analysedSize: { width: 0, height: 0 },
  };
}

// ---------------------------------------------------------------------------------------------
// Baseline
// ---------------------------------------------------------------------------------------------

async function baselineFromImage({ issue, ref, image, model }) {
  const { summary, description } = issueFields(issue);
  const fallbackLabel = (summary || 'reported defect').slice(0, 80);
  const base = {
    before: ref,
    defectLabel: fallbackLabel,
    defectDescription: '',
    defectVisible: ANSWER.UNCERTAIN,
    defectBox: null,
    sceneDescription: '',
    model: null,
    createdAt: nowIso(),
    analysisError: null,
  };
  if (!hasApiKey()) return { ...base, analysisError: AI_UNAVAILABLE };

  try {
    const p = baselinePrompt({
      imageB64: toBase64(image.buffer),
      width: image.width,
      height: image.height,
      summary,
      description,
    });
    const out = await callClaude({ model, ...p, effort: EFFORT.baseline, maxTokens: TOKENS.baseline, label: 'baseline' });
    const visible = [ANSWER.YES, ANSWER.NO, ANSWER.UNCERTAIN].includes(out.defectVisible) ? out.defectVisible : ANSWER.UNCERTAIN;
    return {
      ...base,
      defectLabel: (typeof out.defectLabel === 'string' && out.defectLabel.trim()) || fallbackLabel,
      defectDescription: typeof out.defectDescription === 'string' ? out.defectDescription.trim() : '',
      defectVisible: visible,
      defectBox: visible === ANSWER.NO ? null : clampBox(out.defectBox, image.width, image.height),
      sceneDescription: typeof out.sceneDescription === 'string' ? out.sceneDescription.trim() : '',
      model: out._meta?.model || model,
    };
  } catch (err) {
    if (!(err instanceof ClaudeUnavailableError)) console.error('[ghostline] baseline analysis failed', err);
    return { ...base, analysisError: `${AI_UNAVAILABLE}: ${errMessage(err)}` };
  }
}

/**
 * Analyse the BEFORE photo of a work item.
 * @param {{ issue: object, beforeMeta: object, model?: string }} args
 * @returns {Promise<import('../contracts.js').Baseline & {defectVisible:string, analysisError:string|null}>}
 * @throws when the photo cannot be downloaded or decoded (callers record a job error)
 */
export async function analyzeBaseline({ issue, beforeMeta, model, beforeRef = null, beforeImage = null } = {}) {
  const { ref, image } = await obtainPhoto(beforeMeta, beforeRef, beforeImage);
  return baselineFromImage({ issue, ref, image, model: model || resolveModel('live') });
}

// ---------------------------------------------------------------------------------------------
// Verify
// ---------------------------------------------------------------------------------------------

/**
 * Why a verdict question was never put to the model (`verdict.analysis.unanswered[key]`). Its answer
 * field then holds the ANSWER.UNCERTAIN placeholder, which is not a model's "unsure".
 */
export const UNANSWERED = Object.freeze({
  PHOTO_CHECK: 'photo-check-failed', // a hard forensic flag decided the verdict first
  MODEL_UNAVAILABLE: 'model-unavailable', // no API key, or the model could not be reached
  CHECK_FAILED: 'check-failed', // the visual check errored part-way
  DIFFERENT_PLACE: 'different-place', // the after photo is clearly somewhere else
  NO_COMMENT: 'no-comment', // no resolution comment to check the photo against
});

function unreadableVerdict({ afterRef, which, err, resolutionComment, model }) {
  return {
    verdict: VERDICT.UNCERTAIN,
    confidence: 0,
    samePlace: ANSWER.UNCERTAIN,
    defectResolved: ANSWER.UNCERTAIN,
    claimSupported: ANSWER.UNCERTAIN,
    reasons: [`Ghostline couldn't read the ${which} photo (${errMessage(err)}). Upload a JPEG or PNG photo and verify the fix again.`],
    flags: [],
    afterRegionBox: null,
    remainingDefectBox: null,
    after: afterRef,
    resolutionComment: resolutionComment || null,
    model: model || null,
    createdAt: nowIso(),
    evidenceAttachmentId: null,
    analysis: null,
  };
}

/**
 * Verify an AFTER photo against the baseline.
 * @param {object} args
 * @param {object} args.issue            raw Jira issue (summary, description, created)
 * @param {object|null} args.baseline    Baseline from analyzeBaseline (re-derived if missing)
 * @param {object} [args.beforeMeta]     defaults to baseline.before
 * @param {object} args.afterMeta
 * @param {string|object|null} [args.resolutionComment]  plain text or ADF
 * @param {{issueKey, attachmentId, dhash}[]} [args.otherPhotos]  photos of other issues (reuse check)
 * @param {{threshold?:number, exemplars?:object[]}} [args.calibration]
 * @param {string} [args.model]
 * @param {object} [args.beforeRef]  optional precomputed PhotoRef (+ beforeImage) to skip a download
 * @param {object} [args.afterRef]   optional precomputed PhotoRef (+ afterImage)
 * @param {number|null} [args.alignmentScore]  panel ghost-overlay match (0..1) for this after photo
 * @param {'camera'|'file'|null} [args.captureSource]  how the panel captured it
 * @param {(stage:string, partial:object)=>void} [args.onProgress]  live progress: called with the stage
 *        now running (VERIFY_STAGES) and the answers known so far ({samePlace, defectResolved, ...}).
 *        Fire-and-forget: it must not throw or block (errors are swallowed).
 * @param {(crops:{before:object, after:object})=>void} [args.onCrops]  called once with the two crops
 *        the model compared, after both calls succeeded ({buffer,width,height,region} each, region in
 *        analysed-image pixels; before.defectBox = the reported defect in the same pixel space).
 * @returns {Promise<import('../contracts.js').Verdict>}
 */
export async function verifyFix({
  issue,
  baseline = null,
  beforeMeta = null,
  afterMeta,
  resolutionComment = null,
  otherPhotos = [],
  calibration = {},
  model,
  beforeRef = null,
  beforeImage = null,
  afterRef = null,
  afterImage = null,
  alignmentScore = null,
  captureSource = null,
  holdNoCaptureTime = false, // #490: live checks only, from the admin setting; audits leave it off
  thresholds = null, // admin forensic thresholds (src/settings.js forensicThresholds); null = contract defaults
  onProgress = null,
  onCrops = null,
} = {}) {
  const modelName = model || resolveModel('live');
  const partial = {};
  const progress = (stage, patch = {}) => {
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) partial[k] = v;
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(stage, { ...partial });
    } catch {
      /* progress is cosmetic */
    }
  };
  const threshold = Number.isFinite(Number(calibration?.threshold)) ? Number(calibration.threshold) : THRESHOLDS.PASS_MIN_CONFIDENCE;
  const exemplars = Array.isArray(calibration?.exemplars) ? calibration.exemplars : [];
  const comment = adfToText(resolutionComment).trim();
  const { created: issueCreated, summary } = issueFields(issue);

  // 1. Load both photos.
  let after;
  try {
    after = await obtainPhoto(afterMeta, afterRef, afterImage);
  } catch (err) {
    return unreadableVerdict({ afterRef: afterRef || refFromMeta(afterMeta), which: 'after', err, resolutionComment: comment, model: null });
  }
  let before;
  try {
    before = await obtainPhoto(beforeMeta || baseline?.before, beforeRef, beforeImage);
  } catch (err) {
    return unreadableVerdict({ afterRef: after.ref, which: 'before', err, resolutionComment: comment, model: null });
  }

  // 2. Deterministic forensics first: they cannot hallucinate.
  progress('forensics');
  let flags = [];
  try {
    flags =
      runForensics({ before: before.ref, after: after.ref, issueCreated, otherPhotos: otherPhotos || [], alignmentScore, captureSource, ...(thresholds ? { thresholds } : {}) }) || [];
  } catch (err) {
    console.error('[ghostline] forensics failed', err);
    flags = [];
  }

  const result = {
    samePlace: ANSWER.UNCERTAIN,
    samePlaceConfidence: 0,
    defectResolved: ANSWER.UNCERTAIN,
    resolvedConfidence: 0,
    claimSupported: ANSWER.UNCERTAIN,
    claimConfidence: 0,
  };
  const analysis = {
    samePlaceConfidence: 0,
    resolvedConfidence: 0,
    claimConfidence: 0,
    samePlaceReason: '',
    viewpointChange: null,
    observation: '',
    claimReason: '',
    claims: [],
    beforeBox: null,
    beforeCropRegion: null,
    afterCropRegion: null,
    threshold,
    models: [],
  };
  let afterRegionBox = null;
  let remainingDefectBox = null;
  let claimApplicable = comment.length > 0;
  let defectVisible = baseline?.defectVisible ?? null;
  const notes = [];
  // Which questions the model actually answered. An unanswered one keeps the ANSWER.UNCERTAIN
  // placeholder in its field; `analysis.unanswered` says why it was never asked, so the UI can show
  // "Not needed: a photo check failed" instead of an amber "Unsure" for a check that never ran.
  const answered = new Set();
  let stopReason = null;

  const finish = (combined) => {
    const unanswered = {};
    for (const key of ['samePlace', 'defectResolved', 'claimSupported']) {
      if (answered.has(key)) continue;
      unanswered[key] =
        stopReason !== UNANSWERED.PHOTO_CHECK && key === 'claimSupported' && !comment ? UNANSWERED.NO_COMMENT : stopReason || UNANSWERED.CHECK_FAILED;
    }
    analysis.unanswered = unanswered;
    return finishWith(combined);
  };
  const finishWith = (combined) => ({
    verdict: combined.verdict,
    confidence: combined.confidence,
    samePlace: result.samePlace,
    defectResolved: result.defectResolved,
    claimSupported: result.claimSupported,
    reasons: [...combined.reasons, ...notes],
    flags,
    afterRegionBox,
    remainingDefectBox,
    after: after.ref,
    // The location check's result is stored instead of the coordinates (src/privacy/minimize.js).
    gpsDistanceMeters: gpsDistance(before?.ref?.gps, after.ref?.gps),
    resolutionComment: comment || null,
    model: analysis.models[0] || null,
    createdAt: nowIso(),
    evidenceAttachmentId: null,
    analysis,
  });

  const hardFlag = flags.some((f) => f && f.hard);
  progress(hardFlag || !hasApiKey() ? 'deciding' : 'same-place', {
    forensics: { flags: flags.length, hard: hardFlag, codes: flags.map((f) => f?.code).filter(Boolean).slice(0, 6) },
  });
  if (hardFlag) {
    stopReason = UNANSWERED.PHOTO_CHECK;
    return finish(combine({ flags }));
  }
  if (!hasApiKey()) {
    stopReason = UNANSWERED.MODEL_UNAVAILABLE;
    return finish(combine({ flags, modelAvailable: false, holdNoCaptureTime }));
  }

  const useModel = (out) => {
    const m = out?._meta?.model || modelName;
    if (!analysis.models.includes(m)) analysis.models.push(m);
    return out;
  };

  try {
    // 3. Baseline: reuse the stored one, re-derive it if it is missing.
    let bl = baseline;
    if (!bl || !bl.defectLabel) {
      progress('baseline');
      bl = await baselineFromImage({ issue, ref: before.ref, image: before.image, model: modelName });
      if (bl.model && !analysis.models.includes(bl.model)) analysis.models.push(bl.model);
      defectVisible = bl.defectVisible ?? null;
      progress('same-place');
    }
    const beforeSize = { width: before.image.width, height: before.image.height };
    const afterSize = { width: after.image.width, height: after.image.height };
    const storedSize = bl.before?.analysedSize?.width ? bl.before.analysedSize : beforeSize;
    const beforeBox = bl.defectBox ? clampBox(scaleBox(bl.defectBox, storedSize, beforeSize), beforeSize.width, beforeSize.height) : null;
    analysis.beforeBox = beforeBox;

    // 4. Same place? Full pair, downsized to PAIR_EDGE (boxes are mapped back to the analysed size).
    const [pairBefore, pairAfter] = await Promise.all([downsizeFor(before.image, PAIR_EDGE), downsizeFor(after.image, PAIR_EDGE)]);
    const pairBeforeSize = { width: pairBefore.width, height: pairBefore.height };
    const pairAfterSize = { width: pairAfter.width, height: pairAfter.height };
    const pair = useModel(
      await callClaude({
        model: modelName,
        label: 'pair',
        ...pairPrompt({
          beforeB64: toBase64(pairBefore.buffer),
          afterB64: toBase64(pairAfter.buffer),
          beforeSize: pairBeforeSize,
          afterSize: pairAfterSize,
          baseline: { ...bl, defectBox: beforeBox ? clampBox(scaleBox(beforeBox, beforeSize, pairBeforeSize), pairBeforeSize.width, pairBeforeSize.height) : null },
          summary,
        }),
        effort: EFFORT.pair,
        maxTokens: TOKENS.pair,
      }),
    );
    result.samePlace = pair.samePlace;
    result.samePlaceConfidence = pair.samePlaceConfidence;
    answered.add('samePlace');
    analysis.samePlaceConfidence = pair.samePlaceConfidence;
    analysis.samePlaceReason = pair.samePlaceReason || '';
    analysis.viewpointChange = pair.viewpointChange || null;
    const pairRegion = pair.samePlace === ANSWER.NO ? null : clampBox(pair.afterRegionBox, pairAfterSize.width, pairAfterSize.height);
    afterRegionBox = pairRegion ? clampBox(scaleBox(pairRegion, pairAfterSize, afterSize), afterSize.width, afterSize.height) : null;
    if (analysis.samePlaceReason) notes.push(`Same place? ${analysis.samePlaceReason}`);

    const clearlyElsewhere = pair.samePlace === ANSWER.NO && Number(pair.samePlaceConfidence) >= DECISIVE_NO_CONFIDENCE;
    progress(clearlyElsewhere ? 'deciding' : 'fixed', {
      samePlace: pair.samePlace,
      samePlaceConfidence: pair.samePlaceConfidence,
      samePlaceReason: snippet(analysis.samePlaceReason),
    });
    if (clearlyElsewhere) {
      // No point zooming into a different place; the verdict is already decided.
      claimApplicable = false;
      stopReason = UNANSWERED.DIFFERENT_PLACE;
      analysis.observation = 'Not assessed: the after photo shows a different place.';
      analysis.claimReason = 'Not assessed: the after photo shows a different place.';
    } else {
      // 5. Localize -> crop -> compare, with the claim check running concurrently on the same crops.
      const beforeCropBox = beforeBox || centerBox(beforeSize.width, beforeSize.height);
      const afterCropBox = afterRegionBox || clampBox(scaleBox(beforeCropBox, beforeSize, afterSize), afterSize.width, afterSize.height);
      const [bc, ac] = await Promise.all([
        crop(before.image.buffer, beforeCropBox, { pad: CROP_PAD, size: CROP_SIZE }),
        crop(after.image.buffer, afterCropBox, { pad: CROP_PAD, size: CROP_SIZE }),
      ]);
      analysis.beforeCropRegion = cropRegion(bc);
      analysis.afterCropRegion = cropRegion(ac);
      const bcB64 = toBase64(bc.buffer);
      const acB64 = toBase64(ac.buffer);

      let compareDone = false;
      let claimDone = !claimApplicable;
      const comparePromise = callClaude({
        model: modelName,
        label: 'compare',
        ...cropComparePrompt({
          beforeCropB64: bcB64,
          afterCropB64: acB64,
          cropSize: { before: { width: bc.width, height: bc.height }, after: { width: ac.width, height: ac.height } },
          defectLabel: bl.defectLabel,
          exemplars,
        }),
        effort: EFFORT.compare,
        maxTokens: TOKENS.compare,
      }).then((cmp) => {
        compareDone = true;
        progress(claimDone ? 'deciding' : 'claim', {
          defectResolved: cmp?.defectResolved,
          resolvedConfidence: cmp?.resolvedConfidence,
          observation: snippet(cmp?.observation),
        });
        return cmp;
      });
      // If building the claim call throws synchronously, the outer catch returns while the comparison
      // is still in flight: never let its later rejection go unhandled (allSettled awaits it normally).
      comparePromise.catch(() => {});
      // 6. Matches the claim? It needs only the comment, the baseline, the same-place finding and the
      //    crops, so it does not wait for the comparison's observation: it reads the crops itself.
      const claimPromise = claimApplicable
        ? callClaude({
            model: modelName,
            label: 'claim',
            ...claimPrompt({
              resolutionComment: comment,
              defectLabel: bl.defectLabel,
              observation: null,
              samePlaceReason: analysis.samePlaceReason,
              images: [
                { label: `BEFORE crop of the defect area, ${bc.width}×${bc.height} px`, b64: bcB64 },
                { label: `AFTER crop of the same area, ${ac.width}×${ac.height} px`, b64: acB64 },
              ],
            }),
            effort: EFFORT.claim,
            maxTokens: TOKENS.claim,
          }).then((claim) => {
            claimDone = true;
            progress(compareDone ? 'deciding' : 'fixed', { claimSupported: claim?.claimSupported, claimReason: snippet(claim?.claimReason) });
            return claim;
          })
        : null;
      if (!claimApplicable) progress('fixed', { claimSupported: 'skipped' });
      // Wait for both (allSettled, so a failure of one never leaves the other mutating the result later).
      const [cmpSettled, claimSettled] = await Promise.allSettled([comparePromise, claimPromise]);
      if (cmpSettled.status === 'rejected') throw cmpSettled.reason;
      if (claimSettled.status === 'rejected') throw claimSettled.reason;

      const cmp = useModel(cmpSettled.value);
      result.defectResolved = cmp.defectResolved;
      result.resolvedConfidence = cmp.resolvedConfidence;
      answered.add('defectResolved');
      analysis.resolvedConfidence = cmp.resolvedConfidence;
      analysis.observation = cmp.observation || '';
      if (analysis.observation) notes.push(`Fixed? ${analysis.observation}`);
      if (cmp.defectResolved === ANSWER.NO) {
        remainingDefectBox = mapCropBoxToImage(cmp.remainingDefectBox, ac, afterSize);
      }
      // "What the AI saw": handed over only once both model calls actually judged these crops, with
      // the reported defect box in the same (analysed BEFORE image) pixel space as the crop region.
      if (typeof onCrops === 'function') {
        try {
          onCrops({
            before: { buffer: bc.buffer, width: bc.width, height: bc.height, region: analysis.beforeCropRegion, defectBox: beforeBox },
            after: { buffer: ac.buffer, width: ac.width, height: ac.height, region: analysis.afterCropRegion },
          });
        } catch {
          /* persisting the crops is best effort */
        }
      }

      if (claimApplicable) {
        const claim = useModel(claimSettled.value);
        result.claimSupported = claim.claimSupported;
        result.claimConfidence = claim.claimConfidence;
        answered.add('claimSupported');
        analysis.claimConfidence = claim.claimConfidence;
        analysis.claimReason = claim.claimReason || '';
        analysis.claims = Array.isArray(claim.claims) ? claim.claims.slice(0, 10) : [];
        if (analysis.claimReason) notes.push(`Matches the comment? ${analysis.claimReason}`);
      } else {
        analysis.claimReason = NO_RESOLUTION_COMMENT;
        notes.push('No resolution comment to check against the photo.');
      }
    }
    progress('deciding');
  } catch (err) {
    if (err instanceof ClaudeUnavailableError) {
      // Traceable in `forge logs`: which failure made the analysis unavailable (no prompt or key).
      console.warn(`[ghostline] verify analysis unavailable reason=${err.reason} status=${err.status ?? '-'}`);
    } else {
      console.error('[ghostline] verify analysis failed', err);
    }
    notes.length = 0;
    // The site's monthly AI budget is used up (pipeline/budget.js): say so in plain words.
    notes.push(err instanceof ClaudeUnavailableError && err.reason === 'budget' ? BUDGET_PAUSED_REASON : `Detail: ${errMessage(err)}`);
    afterRegionBox = null;
    remainingDefectBox = null;
    // Nothing was compared: the verdict must not point at crops (the panel shows stored crops only
    // for a verdict whose analysis has crop regions).
    analysis.beforeCropRegion = null;
    analysis.afterCropRegion = null;
    stopReason = err instanceof ClaudeUnavailableError ? UNANSWERED.MODEL_UNAVAILABLE : UNANSWERED.CHECK_FAILED;
    const unavailable = combine({ flags, modelAvailable: false });
    if (!(err instanceof ClaudeUnavailableError && RATE_LIMIT_STATUSES.includes(err.status))) return finish(unavailable);
    // Too busy, not broken: the audit job retries the item later instead of recording this verdict
    // (src/jobs/audit.js); a live verdict leads with the rate limit when the key itself is throttled.
    analysis.rateLimit = { status: err.status, retryAfterSec: err.retryAfter ?? null };
    return finish(err.status === 429 ? { ...unavailable, reasons: [RATE_LIMITED_REASON, ...unavailable.reasons] } : unavailable);
  }

  return finish(
    combine({
      flags,
      ...result,
      threshold,
      modelAvailable: true,
      claimApplicable,
      defectVisible,
      holdNoCaptureTime,
    }),
  );
}
