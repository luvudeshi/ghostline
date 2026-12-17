// Per-project calibration that honours the admin settings:
//   - reviewer decisions made before an admin "reset calibration" are ignored
//   - the admin PASS minimum replaces the built-in default of 70 (and shifts calibrated values)
// Falls back to the plain SQL calibration / contract defaults on any error.
import { THRESHOLDS } from './contracts.js';
import { recentReviews, computeCalibration } from './store/sql.js';
import { getSettings, applyThresholdSettings, getCalibrationReset } from './settings.js';

const WINDOW = 50; // same window as store/sql.js calibration()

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
 *   resetAt:string|null, exemplars:object[], passMinConfidence:number}>}
 */
export async function effectiveCalibration(projectKey, { settings = null } = {}) {
  const s = settings || (await getSettings());
  // Own key calibrationReset:<KEY> (or the legacy value in settings:v1). Never throws.
  const resetAt = (await getCalibrationReset(projectKey, s)) || null;
  const passMin = Number(s?.thresholds?.passMinConfidence) || THRESHOLDS.PASS_MIN_CONFIDENCE;
  let decisions = [];
  try {
    decisions = decisionsSince((await recentReviews(projectKey, WINDOW)) || [], resetAt);
  } catch (e) {
    console.warn(`[ghostline] calibration unavailable for ${projectKey}: ${e?.message || e}`);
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
    exemplars: decisions.slice(0, 6).map((r) => ({
      defectLabel: r.defectLabel || '',
      modelVerdict: r.modelVerdict,
      decision: r.decision,
      note: r.note || '',
    })),
  };
}
