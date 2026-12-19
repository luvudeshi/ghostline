/**
 * Operations impact of Done-but-not-fixed work items, in visits (no money: that would need a cost setting).
 *
 * Source (docs/PROJECT_BRIEF.md section 2): a missed first-time fix costs about 1.6 extra visits (Aberdeen).
 * It is a vendor-sourced industry average, so the UI always says "estimated", names the source and shows the
 * multiplication it did. Only still-broken work items count (a model Not fixed or a reviewer's Rejected);
 * Needs review is left out until a person decides it.
 *
 * Pure and dependency-free. static/gadget/src/lib/impact.js is a byte-for-byte copy (each Custom UI app builds
 * on its own); test/ui-audit.impact.test.js fails if the two drift apart.
 */

/** Extra visits per missed first-time fix (Aberdeen benchmark, PROJECT_BRIEF section 2). */
export const VISITS_PER_MISSED_FIX = 1.6;

/** The benchmark's source, as the UI names it. */
export const IMPACT_SOURCE = 'Aberdeen benchmark';

/**
 * Estimated repeat visits for `stillBroken` work items. Visits round to the nearest whole visit.
 * Bad or negative input counts as 0; a non-integer count is floored (it is a count of work items).
 * @returns {{ stillBroken: number, visitsPerMissedFix: number, visits: number }}
 */
export function estimateRepeatVisits({ stillBroken, visitsPerMissedFix = VISITS_PER_MISSED_FIX } = {}) {
  const n = Number(stillBroken);
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  const r = Number(visitsPerMissedFix);
  const rate = Number.isFinite(r) && r > 0 ? r : VISITS_PER_MISSED_FIX;
  // toFixed first so float noise (5 x 1.6 = 8.000000000000002) never tips the rounding.
  const visits = Math.round(Number((count * rate).toFixed(6)));
  return { stillBroken: count, visitsPerMissedFix: rate, visits };
}

const plural = (n, one, many) => (n === 1 ? one : many);

/** "1.6" (never "1.60" or "1,6": the benchmark is quoted as written). */
const rateText = (rate) => String(Number(rate.toFixed(2)));

/**
 * The parts of the on-screen line, so a surface can emphasize the estimate and keep the derivation quiet.
 * Null when there is nothing to say (no still-broken work item).
 */
export function repeatVisitsCopy(estimate) {
  if (!estimate || !(estimate.visits > 0)) return null;
  const { visits, stillBroken, visitsPerMissedFix } = estimate;
  const lead = `An estimated ${visits} repeat ${plural(visits, 'visit', 'visits')}`;
  const math = `${stillBroken} still broken × ${rateText(visitsPerMissedFix)} extra visits per missed fix (${IMPACT_SOURCE}).`;
  return {
    lead,
    math,
    /** The whole line, for copy-paste (Devpost, video) and tests. */
    line: `${lead}: ${math}`,
  };
}

/** The "How is this estimated?" answer, worded as in PROJECT_BRIEF section 2. */
export const IMPACT_METHOD = [
  `Aberdeen's field-service benchmark puts the cost of a missed first-time fix at about ${rateText(VISITS_PER_MISSED_FIX)} extra visits.`,
  `Ghostline multiplies that average by the work items closed as Done whose after photo still shows the problem, then rounds to whole visits.`,
  'Work items that need review are not counted until a reviewer rejects the fix.',
  "The benchmark is vendor research, an industry average, not a count of your team's visits.",
];
