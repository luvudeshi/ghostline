/** The most photo-wall tiles in one row at wide widths. */
export const WALL_MAX_COLS = 6;

/**
 * Columns for a wall of n tiles at wide widths: the fewest rows of at most 6, filled as evenly as possible, so the
 * last row is never one tile alone on an empty plate (7 as 4 + 3, 10 as 5 + 5, 16 as 6 + 6 + 4).
 */
export function wallColumns(n) {
  if (!(n > 0)) return 1;
  return Math.min(WALL_MAX_COLS, Math.ceil(n / Math.ceil(n / WALL_MAX_COLS)));
}
