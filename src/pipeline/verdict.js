/**
 * Verdict combiner (pure). Turns deterministic forensic flags plus the three model answers
 * (same place? fixed? claim supported?) into a single pass / fail / uncertain verdict.
 *
 * Rules (docs/INTERNAL_API.md):
 *  1. Any hard forensic flag -> FAIL (confidence 95). The model is not consulted.
 *  2. Model unavailable -> UNCERTAIN.
 *  3. samePlace 'no' with confidence >= 60 -> FAIL.
 *  4. defectResolved 'no' with confidence >= 60 -> FAIL.
 *  5. All answers 'yes', min(confidences) >= threshold and at most one soft flag -> PASS.
 *  6. Otherwise -> UNCERTAIN (human review queue).
 */
import { ANSWER, THRESHOLDS, VERDICT } from '../contracts.js';

/** Confidence at or above which a model 'no' is decisive enough to fail without a human. */
export const DECISIVE_NO_CONFIDENCE = 60;

/** Confidence reported for verdicts forced by hard forensic flags. */
export const HARD_FLAG_CONFIDENCE = 95;

/** Maximum number of soft (non-hard) forensic flags still compatible with an automatic PASS. */
export const MAX_SOFT_FLAGS_FOR_PASS = 1;

const FLAG_TEXT = {
  after_identical_to_before: 'The after photo is the same image as the before photo',
  after_reused_from_other_issue: 'The after photo was reused from another work item',
  after_similar_to_other_issue: 'The after photo closely resembles a photo on another work item',
  after_captured_before_ticket: 'The after photo was taken before this work item was created',
  after_captured_before_before: 'The after photo was taken before the before photo',
  gps_mismatch: 'The after photo was taken far from where the before photo was taken',
  no_exif: 'The after photo has no camera metadata (capture time / location cannot be checked)',
  low_alignment: 'The after photo was taken from a noticeably different angle than the before photo',
};

/** Human-readable sentence for a forensic flag, including its detail when present. */
export function describeFlag(flag) {
  if (!flag) return '';
  const base = FLAG_TEXT[flag.code] || `Forensic check: ${flag.code}`;
  const detail = typeof flag.detail === 'string' ? flag.detail.trim() : '';
  if (!detail) return base;
  // forensics.js writes complete sentences; use them as-is. Short fragments get the base text.
  if (/[.!?]$/.test(detail) || detail.toLowerCase().startsWith(base.toLowerCase())) return detail;
  return `${base} (${detail})`;
}

function normAnswer(a) {
  return a === ANSWER.YES || a === ANSWER.NO ? a : ANSWER.UNCERTAIN;
}

function normConfidence(c) {
  const n = Number(c);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * @param {object} args
 * @param {{code:string, hard:boolean, detail?:string}[]} [args.flags]
 * @param {'yes'|'no'|'uncertain'} [args.samePlace]
 * @param {number} [args.samePlaceConfidence]
 * @param {'yes'|'no'|'uncertain'} [args.defectResolved]
 * @param {number} [args.resolvedConfidence]
 * @param {'yes'|'no'|'uncertain'} [args.claimSupported]
 * @param {number} [args.claimConfidence]
 * @param {number} [args.threshold]       per-project PASS threshold (calibrated)
 * @param {boolean} [args.modelAvailable]
 * @param {boolean} [args.claimApplicable] false when there is no resolution comment to check;
 *        the claim answer is then reported but not required for a PASS.
 * @returns {{verdict:'pass'|'fail'|'uncertain', confidence:number, reasons:string[]}}
 */
export function combine({
  flags = [],
  samePlace,
  samePlaceConfidence,
  defectResolved,
  resolvedConfidence,
  claimSupported,
  claimConfidence,
  threshold = THRESHOLDS.PASS_MIN_CONFIDENCE,
  modelAvailable = true,
  claimApplicable = true,
} = {}) {
  const safeFlags = Array.isArray(flags) ? flags.filter(Boolean) : [];
  const hardFlags = safeFlags.filter((f) => f.hard);
  const softFlags = safeFlags.filter((f) => !f.hard);
  const softReasons = softFlags.map(describeFlag);
  const thr = Number.isFinite(Number(threshold)) ? Number(threshold) : THRESHOLDS.PASS_MIN_CONFIDENCE;

  // 1. Deterministic evidence of fraud or a non-new photo: fail without asking the model.
  if (hardFlags.length) {
    return {
      verdict: VERDICT.FAIL,
      confidence: HARD_FLAG_CONFIDENCE,
      reasons: [...hardFlags.map(describeFlag), ...softReasons],
    };
  }

  // 2. No model: never auto-pass, never auto-fail on soft evidence alone.
  if (!modelAvailable) {
    return {
      verdict: VERDICT.UNCERTAIN,
      confidence: 0,
      reasons: ['AI analysis unavailable', ...softReasons],
    };
  }

  const sp = normAnswer(samePlace);
  const dr = normAnswer(defectResolved);
  const cs = normAnswer(claimSupported);
  const spC = normConfidence(samePlaceConfidence);
  const drC = normConfidence(resolvedConfidence);
  const csC = normConfidence(claimConfidence);

  // 3. Different place: the photo does not show the asset at all.
  if (sp === ANSWER.NO && spC >= DECISIVE_NO_CONFIDENCE) {
    return {
      verdict: VERDICT.FAIL,
      confidence: spC,
      reasons: [`The after photo does not show the same place or asset (${spC}% confidence)`, ...softReasons],
    };
  }

  // 4. Defect still visible.
  if (dr === ANSWER.NO && drC >= DECISIVE_NO_CONFIDENCE) {
    return {
      verdict: VERDICT.FAIL,
      confidence: drC,
      reasons: [`The defect is still visible in the after photo (${drC}% confidence)`, ...softReasons],
    };
  }

  const claimOk = claimApplicable ? cs === ANSWER.YES : cs !== ANSWER.NO;
  const confidences = [spC, drC];
  if (claimApplicable) confidences.push(csC);
  const minConf = Math.min(...confidences);

  // 5. Everything checks out.
  if (
    sp === ANSWER.YES &&
    dr === ANSWER.YES &&
    claimOk &&
    minConf >= thr &&
    softFlags.length <= MAX_SOFT_FLAGS_FOR_PASS
  ) {
    const reasons = [
      `Same place confirmed (${spC}% confidence)`,
      `Defect no longer visible (${drC}% confidence)`,
    ];
    if (claimApplicable) reasons.push(`Photo supports the resolution comment (${csC}% confidence)`);
    return { verdict: VERDICT.PASS, confidence: minConf, reasons: [...reasons, ...softReasons] };
  }

  // 6. Uncertain: explain exactly what kept it from passing, most important first.
  const reasons = [];
  if (sp === ANSWER.YES && dr === ANSWER.YES && claimApplicable && cs === ANSWER.NO) {
    reasons.push("photo doesn't support the resolution claim");
  }
  if (sp === ANSWER.NO) reasons.push(`The after photo may show a different place (only ${spC}% confidence)`);
  else if (sp === ANSWER.UNCERTAIN) reasons.push('Could not confirm the after photo shows the same place');
  if (dr === ANSWER.NO) reasons.push(`The defect may still be visible (only ${drC}% confidence)`);
  else if (dr === ANSWER.UNCERTAIN) reasons.push('Could not confirm the defect is resolved');
  if (claimApplicable && cs === ANSWER.UNCERTAIN) reasons.push('Could not confirm the resolution comment from the photo');
  if (!claimApplicable && cs === ANSWER.NO) reasons.push("photo doesn't support the resolution claim");

  const answered = sp === ANSWER.YES && dr === ANSWER.YES && claimOk;
  if (answered && minConf < thr) {
    reasons.push(`Confidence ${minConf}% is below this project's pass threshold of ${Math.round(thr)}%`);
  }
  if (softFlags.length > MAX_SOFT_FLAGS_FOR_PASS) {
    reasons.push(`${softFlags.length} photo metadata warnings need a human look`);
  }
  if (!reasons.length) reasons.push('Evidence is inconclusive');

  // Confidence of an uncertain verdict: how sure we are about the answers we did get.
  const known = [];
  if (sp !== ANSWER.UNCERTAIN) known.push(spC);
  if (dr !== ANSWER.UNCERTAIN) known.push(drC);
  if (claimApplicable && cs !== ANSWER.UNCERTAIN) known.push(csC);
  const confidence = known.length ? Math.min(...known) : 0;

  return { verdict: VERDICT.UNCERTAIN, confidence, reasons: [...reasons, ...softReasons] };
}
