/**
 * Verdict combiner (pure). Turns deterministic forensic flags plus the three model answers
 * (same place? fixed? claim supported?) into a single pass / fail / uncertain verdict.
 *
 * Rules (docs/INTERNAL_API.md):
 *  1. Any hard forensic flag -> FAIL (confidence 95). The model is not consulted.
 *  2. Model unavailable -> UNCERTAIN.
 *  3. samePlace 'no' with confidence >= 60 -> FAIL.
 *  4. defectResolved 'no' with confidence >= 60 -> FAIL.
 *  5. All answers 'yes', min(confidences) >= threshold, at most one soft flag (and no `no_exif` flag when `holdNoCaptureTime` is on) -> PASS.
 *  6. Otherwise -> UNCERTAIN (human review queue).
 *  A before photo that doesn't show the reported problem never gives a PASS (#501): "the problem is gone"
 *  proves nothing when it was never there to see. Rules 1 to 4 still apply, then a reviewer decides.
 */
import { ANSWER, FLAGS, THRESHOLDS, VERDICT } from '../contracts.js';

/** Confidence at or above which a model 'no' is decisive enough to fail without a human. */
export const DECISIVE_NO_CONFIDENCE = 60;

/** Confidence reported for verdicts forced by hard forensic flags. */
export const HARD_FLAG_CONFIDENCE = 95;

/** Maximum number of soft (non-hard) forensic flags still compatible with an automatic PASS. */
export const MAX_SOFT_FLAGS_FOR_PASS = 1;

const FLAG_TEXT = {
  after_identical_to_before: 'The after photo is the same picture as the before photo',
  after_reused_from_other_issue: 'The after photo is already attached to another work item',
  after_similar_to_other_issue: 'The after photo closely resembles a photo on another work item',
  after_captured_before_ticket: 'The after photo was taken before this work item was reported',
  after_captured_before_before: 'The after photo was taken earlier than the before photo',
  gps_mismatch: 'The after photo was taken far from where the before photo was taken',
  no_exif: "The after photo has no capture time, so Ghostline can't date it",
  low_alignment: 'The after photo was taken from a noticeably different angle than the before photo',
};

/** Reason shown when the visual check could not run (design system, panel errors table). */
export const VISUAL_CHECK_UNAVAILABLE = 'The visual check is unavailable right now, so a reviewer will decide';

/** Reason shown when the before photo doesn't show the reported problem (#501). */
export const PROBLEM_NOT_IN_BEFORE = "The before photo doesn't show the reported problem, so a reviewer will decide";

/** Certainty in words first, the number second (design system microcopy rule 5): "fairly sure, 81%". */
export function certaintyText(pct) {
  return `${certaintyWord(pct)}, ${pct}%`;
}

function certaintyWord(pct) {
  return pct >= 85 ? 'sure' : pct >= 60 ? 'fairly sure' : 'unsure';
}

/** Human-readable sentence for a forensic flag, including its detail when present. */
export function describeFlag(flag) {
  if (!flag) return '';
  const base = FLAG_TEXT[flag.code] || `Photo check: ${String(flag.code).replace(/_/g, ' ')}`;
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
 * @param {'yes'|'no'|'uncertain'|null} [args.defectVisible] whether the before photo shows the reported
 *        problem (Baseline.defectVisible); only 'no' matters, records written before it was stored have none.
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
  defectVisible = null,
  holdNoCaptureTime = false,
} = {}) {
  const safeFlags = Array.isArray(flags) ? flags.filter(Boolean) : [];
  const hardFlags = safeFlags.filter((f) => f.hard);
  const softFlags = safeFlags.filter((f) => !f.hard);
  const softReasons = softFlags.map(describeFlag);
  // #490, opt-in project setting (live checks only): an after photo with no capture time is never verified
  // automatically; a reviewer decides. Off by default, and audits never set it.
  const noCaptureTime = holdNoCaptureTime && softFlags.some((f) => f.code === FLAGS.NO_EXIF.code);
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
      reasons: [VISUAL_CHECK_UNAVAILABLE, ...softReasons],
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
      reasons: [`The after photo shows a different place (${certaintyText(spC)})`, ...softReasons],
    };
  }

  // 4. Defect still visible.
  if (dr === ANSWER.NO && drC >= DECISIVE_NO_CONFIDENCE) {
    return {
      verdict: VERDICT.FAIL,
      confidence: drC,
      reasons: [`The reported problem is still visible in the after photo (${certaintyText(drC)})`, ...softReasons],
    };
  }

  if (defectVisible === ANSWER.NO) {
    const mismatch = cs === ANSWER.NO ? ["The after photo doesn't match the comment"] : [];
    return { verdict: VERDICT.UNCERTAIN, confidence: Math.min(spC, drC), reasons: [PROBLEM_NOT_IN_BEFORE, ...mismatch, ...softReasons] };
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
    softFlags.length <= MAX_SOFT_FLAGS_FOR_PASS &&
    !noCaptureTime
  ) {
    const reasons = [
      `The after photo shows the same place (${certaintyText(spC)})`,
      `The reported problem is gone (${certaintyText(drC)})`,
    ];
    if (claimApplicable) reasons.push(`The after photo matches the comment (${certaintyText(csC)})`);
    return { verdict: VERDICT.PASS, confidence: minConf, reasons: [...reasons, ...softReasons] };
  }

  // 6. Uncertain: explain exactly what kept it from passing, most important first.
  const reasons = [];
  if (sp === ANSWER.YES && dr === ANSWER.YES && claimApplicable && cs === ANSWER.NO) {
    reasons.push("The after photo doesn't match the comment");
  }
  if (sp === ANSWER.NO) reasons.push(`The after photo may show a different place (${certaintyText(spC)})`);
  else if (sp === ANSWER.UNCERTAIN) reasons.push("Ghostline can't tell if the after photo shows the same place");
  if (dr === ANSWER.NO) reasons.push(`The reported problem may still be visible (${certaintyText(drC)})`);
  else if (dr === ANSWER.UNCERTAIN) reasons.push("Ghostline can't tell if the reported problem is fixed");
  if (claimApplicable && cs === ANSWER.UNCERTAIN) reasons.push("Ghostline can't tell if the after photo matches the comment");
  if (!claimApplicable && cs === ANSWER.NO) reasons.push("The after photo doesn't match the comment");

  const answered = sp === ANSWER.YES && dr === ANSWER.YES && claimOk;
  if (answered && minConf < thr) {
    reasons.push(`Ghostline is ${certaintyWord(minConf)} (${minConf}%), but this project needs ${Math.round(thr)}% to verify a fix`);
  }
  if (softFlags.length > MAX_SOFT_FLAGS_FOR_PASS) {
    reasons.push(`${softFlags.length} photo checks found something a reviewer should look at`);
  }
  if (!reasons.length && noCaptureTime) reasons.push('A reviewer should confirm when the after photo was taken');
  if (!reasons.length) reasons.push("The photos don't show clearly whether the problem is fixed");

  // Confidence of an uncertain verdict: how sure we are about the answers we did get.
  const known = [];
  if (sp !== ANSWER.UNCERTAIN) known.push(spC);
  if (dr !== ANSWER.UNCERTAIN) known.push(drC);
  if (claimApplicable && cs !== ANSWER.UNCERTAIN) known.push(csC);
  const confidence = known.length ? Math.min(...known) : 0;

  return { verdict: VERDICT.UNCERTAIN, confidence, reasons: [...reasons, ...softReasons] };
}
