// Per-project calibration that honours the admin settings:
//   - reviewer decisions made before an admin "reset calibration" are ignored
//   - the admin PASS minimum replaces the built-in default of 70 (and shifts calibrated values)
// Falls back to the plain SQL calibration / contract defaults on any error.
import { THRESHOLDS } from './contracts.js';
import { recentReviews, computeCalibration } from './store/sql.js';
import { getSettings, applyThresholdSettings, getCalibrationReset } from './settings.js';

/** How many reviewer decisions calibration counts (same window as store/sql.js calibration()). */
export const CALIBRATION_WINDOW = 50;

/** Pure: decisions on/after the reset time (all of them when there is no reset). */
export function decisionsSince(decisions, resetAt) {
  const t = resetAt ? Date.parse(resetAt) : NaN;
  if (!Number.isFinite(t)) return decisions || [];
  return (decisions || []).filter((d) => {
    const at = Date.parse(d?.at || '');
    return Number.isFinite(at) && at >= t;
  });
}

/**
 * @returns {Promise<{threshold:number, agreementRate:number|null, total:number, calibrated:boolean,
 *   resetAt:string|null, exemplars:object[], passMinConfidence:number, decisions:object[],
 *   unavailable?:true, error?:string}>} `unavailable`/`error` when the reviewer history could not be read
 *   (the numbers are then the defaults, not "no decisions yet").
 */
export async function effectiveCalibration(projectKey, { settings = null } = {}) {
  const s = settings || (await getSettings());
  // Own key calibrationReset:<KEY> (or the legacy value in settings:v1). Never throws.
  const resetAt = (await getCalibrationReset(projectKey, s)) || null;
  const passMin = Number(s?.thresholds?.passMinConfidence) || THRESHOLDS.PASS_MIN_CONFIDENCE;
  let decisions = [];
  let unavailable = null;
  try {
    decisions = decisionsSince((await recentReviews(projectKey, CALIBRATION_WINDOW)) || [], resetAt);
  } catch (e) {
    console.warn(`[ghostline] calibration unavailable for ${projectKey}: ${e?.message || e}`);
    // The verify job keeps going on the defaults; screens that show reviewer history say it is missing
    // instead of "no decisions yet".
    unavailable = `Reviewer history is unavailable right now (${e?.message || 'storage error'}).`;
  }
  const cal = applyThresholdSettings(computeCalibration(decisions), s);
  return {
    threshold: cal.threshold,
    agreementRate: cal.agreementRate ?? null,
    total: cal.total || 0,
    decided: cal.decided || 0,
    uncertainReviewed: cal.uncertainReviewed || 0,
    uncertainApproved: cal.uncertainApproved || 0,
    calibrated: Boolean(cal.calibrated),
    resetAt,
    passMinConfidence: passMin,
    // Decisions that count (after any reset), newest first; screens show these, not older ones.
    decisions,
    ...(unavailable ? { unavailable: true, error: unavailable } : {}),
    exemplars: decisions.slice(0, 6).map((r) => ({
      defectLabel: r.defectLabel || '',
      modelVerdict: r.modelVerdict,
      decision: r.decision,
      note: r.note || '',
    })),
  };
}
