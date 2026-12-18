/**
 * The verifying screen's stage ruler and marks (#97, BLUELINE_V2 3.10 "Panel verifying"). Pure, so the
 * root vitest suite can test it (test/ui-panel.verifyMarks.test.js).
 */

/** The ruler's four labelled ticks, in backend order. */
export const RULER_TICKS = ['Photo checks', 'Same place', 'Fixed', 'Comment'];

const TICK = { baseline: 0, forensics: 0, 'same-place': 1, fixed: 2, claim: 3, deciding: 4 };

/** Which tick the index sits over for a backend stage: 0-3, 4 once deciding, null for an unknown stage. */
export function stageTick(stage) {
  return Object.hasOwn(TICK, stage) ? TICK[stage] : null;
}

/** How many spans between ticks are finished (0-3): each one re-inks once its next step has started. */
export function doneSpans(stage) {
  const t = stageTick(stage);
  return t == null ? 0 : Math.min(t, RULER_TICKS.length - 1);
}

/** The before photo is traced over the after print while the same-place answer is still coming. */
export function traceOn(stage, partial) {
  return stage === 'same-place' && !partial?.samePlace;
}

const ANSWER_KIND = { yes: 'pass', no: 'fail', uncertain: 'uncertain' };

/**
 * The reported area on the after print from the fixed stage on: pending dashes ("Checking here"), then the
 * answer's kind once the close-up comparison lands. null before then, or when a photo check stopped the run.
 */
export function afterMark(stage, partial) {
  const t = stageTick(stage);
  if (t == null || t < 2 || partial?.forensics?.hard) return null;
  const kind = ANSWER_KIND[partial?.defectResolved];
  if (kind) return { kind, label: null };
  // Deciding with no close-up answer: that check never ran (a decisive "different place" skips straight to deciding,
  // as does a missing API key), so nothing is being checked here. A low-confidence "no" still runs it, at `fixed`.
  return stage === 'deciding' ? null : { kind: 'pending', label: 'Checking here' };
}
