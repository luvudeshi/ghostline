/**
 * Turns the registration of a just-taken after photo against the before photo (register.js, run once after a snap or
 * a file pick, never in the live camera loop) into one specific instruction for a retake: "Step back a little",
 * "Move closer", "Move left", "Level the phone".
 *
 * register() returns the after-to-before similarity: P_before = (tx, ty) + scale * R(rotation) * P_after, with tx/ty
 * in before-photo widths. So:
 *  - the scene looks 1/scale times as large in the after photo as in the before photo. Larger (1/scale > 1.06) means
 *    the technician stood too close: "Step back a little". Smaller (< 0.94): "Move closer".
 *  - the after photo's centre shows the before photo's point (tx, ty). tx > 0 means the camera points too far right,
 *    so the person should move left; ty > 0 means it points too low, so move up.
 *  - a turn of more than 3 degrees: "Level the phone".
 * Pure: no DOM. Tested in test/ui-panel.captureHint.test.js.
 */

/** Below this registration confidence the transform is not trusted, and no hint is given. */
export const HINT_MIN_CONFIDENCE = 0.5;
/** The scene looks this much larger (or smaller, 1 / this) before distance is worth a word. */
export const ZOOM_TOLERANCE = 0.06;
/** A shift of the centre, in before-photo widths, worth a word (about a twelfth of the frame). */
export const SHIFT_TOLERANCE = 0.08;
/** A turn, in degrees, worth a word. */
export const TURN_TOLERANCE = 3;

/**
 * @param {{transform?: {scale:number, rotation:number, tx:number, ty:number}, confidence?: number} | null} result
 * @param {{minConfidence?: number}} [options]
 * @returns {{text: string, parts: string[]} | null} null when the photos could not be lined up reliably, or when
 *   they already match well enough that no move would help.
 */
export function captureHint(result, { minConfidence = HINT_MIN_CONFIDENCE } = {}) {
  const t = result?.transform;
  if (!t || !(result.confidence >= minConfidence)) return null;
  if (![t.scale, t.rotation, t.tx, t.ty].every(Number.isFinite) || !(t.scale > 0)) return null;

  // Each candidate with how far past its tolerance it is, so the biggest problem is named first.
  const found = [];
  const zoom = 1 / t.scale;
  if (zoom > 1 + ZOOM_TOLERANCE) found.push({ text: 'step back a little', weight: (zoom - 1) / ZOOM_TOLERANCE });
  else if (zoom < 1 - ZOOM_TOLERANCE) found.push({ text: 'move closer', weight: (1 - zoom) / ZOOM_TOLERANCE });

  const ax = Math.abs(t.tx);
  const ay = Math.abs(t.ty);
  if (Math.max(ax, ay) > SHIFT_TOLERANCE) {
    const horizontal = ax > SHIFT_TOLERANCE ? (t.tx > 0 ? 'left' : 'right') : null;
    const vertical = ay > SHIFT_TOLERANCE ? (t.ty > 0 ? 'up' : 'down') : null;
    const dirs = [horizontal, vertical].filter(Boolean);
    // Both directions only when both are clearly off; otherwise the larger one.
    const words = dirs.length === 2 && Math.min(ax, ay) > SHIFT_TOLERANCE * 1.25 ? dirs : [ax >= ay ? horizontal : vertical];
    found.push({ text: `move ${words.join(' and ')}`, weight: Math.max(ax, ay) / SHIFT_TOLERANCE });
  }

  const deg = Math.abs((t.rotation * 180) / Math.PI);
  if (deg > TURN_TOLERANCE) found.push({ text: 'level the phone', weight: deg / TURN_TOLERANCE });

  if (!found.length) return null;
  found.sort((a, b) => b.weight - a.weight);
  const parts = found.slice(0, 2).map((f) => f.text);
  const sentence = parts.join(', then ');
  return { text: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`, parts };
}
