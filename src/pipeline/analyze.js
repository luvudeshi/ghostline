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
import { downloadAttachment } from './attachments.js';
import { callClaude, hasApiKey, resolveModel, ClaudeUnavailableError } from './claude.js';
import { baselinePrompt, pairPrompt, cropComparePrompt, claimPrompt } from './prompts.js';
import { combine, DECISIVE_NO_CONFIDENCE } from './verdict.js';

export const AI_UNAVAILABLE = 'AI analysis unavailable';
export const NO_RESOLUTION_COMMENT = 'no resolution comment';

/** Output budgets (adaptive thinking shares max_tokens; callClaude doubles once on truncation). */
const TOKENS = { baseline: 8000, pair: 8000, compare: 8000, claim: 6000 };
const CROP_SIZE = 768;
const CROP_PAD = 0.25;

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
  const raw = await downloadAttachment(attachmentId);
  const [exif, image] = await Promise.all([
    readExif(raw).catch(() => ({ capturedAt: null, gps: null, make: null, model: null })),
    normalize(raw),
  ]);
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
    const out = await callClaude({ model, ...p, effort: 'high', maxTokens: TOKENS.baseline });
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

function unreadableVerdict({ afterRef, which, err, resolutionComment, model }) {
  return {
    verdict: VERDICT.UNCERTAIN,
    confidence: 0,
    samePlace: ANSWER.UNCERTAIN,
    defectResolved: ANSWER.UNCERTAIN,
    claimSupported: ANSWER.UNCERTAIN,
    reasons: [`Could not read the ${which} photo (${errMessage(err)}). Upload a JPEG or PNG and verify again.`],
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
  thresholds = null, // admin forensic thresholds (src/settings.js forensicThresholds); null = contract defaults
} = {}) {
  const modelName = model || resolveModel('live');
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
  const notes = [];

  const finish = (combined) => ({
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
    resolutionComment: comment || null,
    model: analysis.models[0] || null,
    createdAt: nowIso(),
    evidenceAttachmentId: null,
    analysis,
  });

  if (flags.some((f) => f && f.hard)) {
    return finish(combine({ flags }));
  }
  if (!hasApiKey()) {
    return finish(combine({ flags, modelAvailable: false }));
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
      bl = await baselineFromImage({ issue, ref: before.ref, image: before.image, model: modelName });
      if (bl.model && !analysis.models.includes(bl.model)) analysis.models.push(bl.model);
    }
    const beforeSize = { width: before.image.width, height: before.image.height };
    const afterSize = { width: after.image.width, height: after.image.height };
    const storedSize = bl.before?.analysedSize?.width ? bl.before.analysedSize : beforeSize;
    const beforeBox = bl.defectBox ? clampBox(scaleBox(bl.defectBox, storedSize, beforeSize), beforeSize.width, beforeSize.height) : null;
    analysis.beforeBox = beforeBox;

    // 4. Same place? Full normalised pair.
    const pair = useModel(
      await callClaude({
        model: modelName,
        ...pairPrompt({
          beforeB64: toBase64(before.image.buffer),
          afterB64: toBase64(after.image.buffer),
          beforeSize,
          afterSize,
          baseline: { ...bl, defectBox: beforeBox },
          summary,
        }),
        effort: 'high',
        maxTokens: TOKENS.pair,
      }),
    );
    result.samePlace = pair.samePlace;
    result.samePlaceConfidence = pair.samePlaceConfidence;
    analysis.samePlaceConfidence = pair.samePlaceConfidence;
    analysis.samePlaceReason = pair.samePlaceReason || '';
    analysis.viewpointChange = pair.viewpointChange || null;
    afterRegionBox = pair.samePlace === ANSWER.NO ? null : clampBox(pair.afterRegionBox, afterSize.width, afterSize.height);
    if (analysis.samePlaceReason) notes.push(`Same place: ${analysis.samePlaceReason}`);

    const clearlyElsewhere = pair.samePlace === ANSWER.NO && Number(pair.samePlaceConfidence) >= DECISIVE_NO_CONFIDENCE;
    if (clearlyElsewhere) {
      // No point zooming into a different place; the verdict is already decided.
      claimApplicable = false;
      analysis.observation = 'Not assessed: the after photo shows a different place.';
      analysis.claimReason = 'Not assessed: the after photo shows a different place.';
    } else {
      // 5. Localize -> crop -> compare.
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

      const cmp = useModel(
        await callClaude({
          model: modelName,
          ...cropComparePrompt({
            beforeCropB64: bcB64,
            afterCropB64: acB64,
            cropSize: { before: { width: bc.width, height: bc.height }, after: { width: ac.width, height: ac.height } },
            defectLabel: bl.defectLabel,
            exemplars,
          }),
          effort: 'high',
          maxTokens: TOKENS.compare,
        }),
      );
      result.defectResolved = cmp.defectResolved;
      result.resolvedConfidence = cmp.resolvedConfidence;
      analysis.resolvedConfidence = cmp.resolvedConfidence;
      analysis.observation = cmp.observation || '';
      if (analysis.observation) notes.push(`Defect area: ${analysis.observation}`);
      if (cmp.defectResolved === ANSWER.NO) {
        remainingDefectBox = mapCropBoxToImage(cmp.remainingDefectBox, ac, afterSize);
      }

      // 6. Matches the claim?
      if (claimApplicable) {
        const claim = useModel(
          await callClaude({
            model: modelName,
            ...claimPrompt({
              resolutionComment: comment,
              defectLabel: bl.defectLabel,
              observation: analysis.observation,
              samePlaceReason: analysis.samePlaceReason,
              images: [
                { label: `BEFORE crop of the defect area, ${bc.width}×${bc.height} px`, b64: bcB64 },
                { label: `AFTER crop of the same area, ${ac.width}×${ac.height} px`, b64: acB64 },
              ],
            }),
            effort: 'medium',
            maxTokens: TOKENS.claim,
          }),
        );
        result.claimSupported = claim.claimSupported;
        result.claimConfidence = claim.claimConfidence;
        analysis.claimConfidence = claim.claimConfidence;
        analysis.claimReason = claim.claimReason || '';
        analysis.claims = Array.isArray(claim.claims) ? claim.claims.slice(0, 10) : [];
        if (analysis.claimReason) notes.push(`Resolution comment: ${analysis.claimReason}`);
      } else {
        analysis.claimReason = NO_RESOLUTION_COMMENT;
        notes.push('No resolution comment to check against the photo.');
      }
    }
  } catch (err) {
    if (!(err instanceof ClaudeUnavailableError)) console.error('[ghostline] verify analysis failed', err);
    notes.length = 0;
    notes.push(`Detail: ${errMessage(err)}`);
    afterRegionBox = null;
    remainingDefectBox = null;
    return finish(combine({ flags, modelAvailable: false }));
  }

  return finish(
    combine({
      flags,
      ...result,
      threshold,
      modelAvailable: true,
      claimApplicable,
    }),
  );
}
