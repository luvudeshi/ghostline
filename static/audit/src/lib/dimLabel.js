/**
 * Where the Audit headline's dimension line puts its measurement ("22 points not verified", about 125px since #344).
 * Pure, so the choice is testable without a browser; DimensionLine (AuditTab.jsx) measures the pixels.
 */

/** The label's side padding while it sits in the line (--gl-space-1-5). */
export const DIM_LABEL_PAD = 6;
/** Label to verified end when it sits outside, to the left (--gl-space-2). */
export const DIM_LABEL_GAP = 8;
/** Line that must show on each side of the label for it to stay in the line. */
export const DIM_LINE_MIN = 12;

/**
 * 'in': in a break in the line, while at least 12px of line shows on each side; 'left': outside, to the left of the
 * verified end, when it fits there; 'below': hanging under the line, centred on the gap (clamped inside the track).
 * `gapPx` is the gap's length, `leftPx` the track left of the verified end, `labelPx` the label text's width.
 */
export function dimLabelPlace(gapPx, leftPx, labelPx) {
  if (gapPx >= labelPx + 2 * (DIM_LABEL_PAD + DIM_LINE_MIN)) return 'in';
  if (leftPx >= labelPx + DIM_LABEL_GAP) return 'left';
  return 'below';
}
