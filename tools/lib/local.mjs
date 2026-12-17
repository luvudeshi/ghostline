/**
 * Runs the real Ghostline pipeline (src/pipeline/analyze.js) on local files, without Jira/Forge.
 * Must be loaded with the Forge shims: node --import ./tools/shims/register.mjs ...
 *
 * Uses analyze.js's precomputed-photo seam (beforeRef/beforeImage/afterRef/afterImage), so no
 * attachment download happens; everything else (forensics, prompts, Claude calls, combiner) is the
 * production code path.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalize, sideBySide } from '../../src/pipeline/image.js';
import { dhash } from '../../src/pipeline/hash.js';
import { readExif } from '../../src/pipeline/exif.js';
import { analyzeBaseline, verifyFix } from '../../src/pipeline/analyze.js';
import { hasApiKey, resolveModel } from '../../src/pipeline/claude.js';
import { THRESHOLDS } from '../../src/contracts.js';
import { withCallLog, summarizeCalls } from './telemetry.mjs';

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic' };
const NO_EXIF = { capturedAt: null, gps: null, make: null, model: null };

/**
 * Read a local photo the way analyze.loadPhoto does (EXIF from the original bytes, dhash of the
 * normalised image). `id` becomes the PhotoRef attachmentId.
 * @returns {Promise<{ref:object, image:{buffer:Buffer,width:number,height:number}, exif:object, path:string}>}
 */
export async function loadLocalPhoto(file, id) {
  const raw = await readFile(file);
  const [exif, image, st] = await Promise.all([readExif(raw).catch(() => NO_EXIF), normalize(raw), stat(file)]);
  const hash = await dhash(image.buffer);
  const ref = {
    attachmentId: String(id || path.basename(file)),
    filename: path.basename(file),
    mimeType: MIME[path.extname(file).toLowerCase()] || 'image/jpeg',
    created: st.mtime.toISOString(),
    authorAccountId: null,
    capturedAt: exif?.capturedAt ?? null,
    gps: exif?.gps ?? null,
    dhash: hash,
    analysedSize: { width: image.width, height: image.height },
  };
  return { ref, image, exif: exif || NO_EXIF, path: file };
}

/** Which boxes to draw (mirrors jobs/effects.evidenceBoxes; that one is used when importable). */
function fallbackEvidenceBoxes(verdict, baseline) {
  const v = verdict || {};
  const beforeBoxes = [];
  const afterBoxes = [];
  if (baseline?.defectBox) beforeBoxes.push({ box: baseline.defectBox, color: 'red', label: baseline.defectLabel || 'defect' });
  if (v.verdict === 'fail' && v.remainingDefectBox) afterBoxes.push({ box: v.remainingDefectBox, color: 'red', label: 'still visible' });
  else if (v.afterRegionBox) {
    const color = v.verdict === 'pass' ? 'green' : 'amber';
    const label = v.verdict === 'pass' ? 'fixed' : v.verdict === 'fail' ? 'not fixed' : 'check';
    afterBoxes.push({ box: v.afterRegionBox, color, label });
  }
  return { beforeBoxes, afterBoxes };
}

let effectsBoxes;
async function evidenceBoxes(verdict, baseline) {
  if (effectsBoxes === undefined) {
    effectsBoxes = await import('../../src/jobs/effects.js').then((m) => (typeof m.evidenceBoxes === 'function' ? m.evidenceBoxes : null)).catch(() => null);
  }
  return (effectsBoxes || fallbackEvidenceBoxes)(verdict, baseline);
}

/**
 * Evidence card PNG (what the live app attaches to the issue) and a debug card that also shows the
 * crop regions sent to the compare step. Boxes are in the normalised (analysed) pixel space.
 */
export async function renderEvidence({ before, after, baseline, verdict, debug = true }) {
  const { beforeBoxes, afterBoxes } = await evidenceBoxes(verdict, baseline);
  const evidence = await sideBySide({ before: before.image.buffer, after: after.image.buffer, beforeBoxes, afterBoxes, verdict });
  if (!debug) return { evidence, debug: null };
  const a = verdict?.analysis || {};
  const dBefore = [
    a.beforeCropRegion && { box: a.beforeCropRegion, color: 'amber', label: 'crop sent' },
    (a.beforeBox || baseline?.defectBox) && { box: a.beforeBox || baseline.defectBox, color: 'red', label: baseline?.defectLabel || 'defect' },
  ].filter(Boolean);
  const dAfter = [
    a.afterCropRegion && { box: a.afterCropRegion, color: 'amber', label: 'crop sent' },
    verdict?.afterRegionBox && { box: verdict.afterRegionBox, color: 'green', label: 'matched region' },
    verdict?.remainingDefectBox && { box: verdict.remainingDefectBox, color: 'red', label: 'still visible' },
  ].filter(Boolean);
  const debugPng = await sideBySide({
    before: before.image.buffer,
    after: after.image.buffer,
    beforeBoxes: dBefore,
    afterBoxes: dAfter,
    verdict: { ...verdict, reasons: [`debug: amber = crops sent to compare, green = matched region, red = defect`, ...(verdict?.reasons || [])] },
  });
  return { evidence, debug: debugPng };
}

/**
 * Baseline + verify on two local photos.
 * @param {object} o
 * @param {{ref, image}} o.before  from loadLocalPhoto
 * @param {{ref, image}} o.after   from loadLocalPhoto
 * @param {string} o.summary
 * @param {string} [o.description]
 * @param {string} [o.comment]     resolution comment
 * @param {string} [o.model]
 * @param {number} [o.threshold]
 * @param {string} [o.created]     issue creation ISO (default: before capture time)
 * @param {{issueKey, attachmentId, dhash}[]} [o.otherPhotos]
 * @param {object[]} [o.exemplars] reviewer corrections ({defectLabel, modelVerdict, decision, note})
 * @param {string} [o.issueKey]
 */
export async function runLocalVerify({ before, after, summary, description = '', comment = '', model, threshold, created, otherPhotos = [], exemplars = [], issueKey = 'LOCAL-1' }) {
  const modelName = model || resolveModel('live');
  const issueCreated = created || before.ref.capturedAt || null;
  const issue = { key: issueKey, fields: { summary: summary || '', description: description || '', created: issueCreated } };
  const thr = Number.isFinite(threshold) ? threshold : THRESHOLDS.PASS_MIN_CONFIDENCE;
  const timings = {};
  const t0 = performance.now();

  const { result, calls } = await withCallLog(async () => {
    let t = performance.now();
    const baseline = await analyzeBaseline({ issue, model: modelName, beforeRef: before.ref, beforeImage: before.image });
    timings.baseline = Math.round(performance.now() - t);
    t = performance.now();
    const verdict = await verifyFix({
      issue,
      baseline,
      afterMeta: null,
      resolutionComment: comment || null,
      otherPhotos,
      calibration: { threshold: thr, exemplars },
      model: modelName,
      beforeRef: before.ref,
      beforeImage: before.image,
      afterRef: after.ref,
      afterImage: after.image,
    });
    timings.verify = Math.round(performance.now() - t);
    return { baseline, verdict };
  });
  timings.pipeline = Math.round(performance.now() - t0);

  return {
    input: { summary, description, comment, model: modelName, threshold: thr, issueCreated, issueKey },
    aiAvailable: hasApiKey(),
    baseline: result.baseline,
    verdict: result.verdict,
    timings,
    calls,
    usage: summarizeCalls(calls),
  };
}
