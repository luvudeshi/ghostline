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

/**
 * The run went straight from the photo checks to deciding: a hard photo-check flag, or no API key (the visual
 * checks never ran, so no same-place answer exists). src/pipeline/analyze.js `progress(hardFlag || !hasApiKey() ...)`.
 */
export function stoppedEarly(stage, partial) {
  return stage === 'deciding' && Boolean(partial?.forensics?.hard || !partial?.samePlace);
}

/** The ruler's tick for a stage; a run stopped at the photo checks stays on tick 0, as the punch list says. */
export function rulerTick(stage, partial) {
  return stoppedEarly(stage, partial) ? 0 : stageTick(stage);
}

/** How many spans between ticks are finished (0-3): each one re-inks once its next step has started. */
export function doneSpans(stage, partial) {
  const t = rulerTick(stage, partial);
  return t == null ? 0 : Math.min(t, RULER_TICKS.length - 1);
}

/** The before photo is traced over the after print while the same-place answer is still coming. */
export function traceOn(stage, partial) {
  return stage === 'same-place' && !partial?.samePlace;
}

/** Mirrors src/pipeline/verdict.js DECISIVE_NO_CONFIDENCE: at or above it a "no" to same-place skips the close-up. */
const DECISIVE_NO_CONFIDENCE = 60;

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
  // The close-up never ran when the run stopped early or the photos are clearly of different places (a decisive "no"
  // skips straight to deciding); nothing is being checked here then. A low-confidence "no" still runs it, and a
  // close-up that errored or timed out keeps its pending brackets until the verdict lands.
  const elsewhere = partial?.samePlace === 'no' && Number(partial?.samePlaceConfidence) >= DECISIVE_NO_CONFIDENCE;
  if (stoppedEarly(stage, partial) || elsewhere) return null;
  return { kind: 'pending', label: 'Checking here' };
}
