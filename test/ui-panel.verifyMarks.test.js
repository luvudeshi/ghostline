import { describe, expect, it } from 'vitest';
import { afterMark, doneSpans, rulerTick, stageTick, traceOn } from '../static/panel/src/lib/verifyMarks.js';
import { DECISIVE_NO_CONFIDENCE } from '../src/pipeline/verdict.js';
import { STAGE_ORDER } from '../static/panel/src/lib/progress.js';

describe('verifying stage ruler and marks (#97)', () => {
  it('maps every backend stage to a tick, in order', () => {
    const ticks = STAGE_ORDER.map(stageTick);
    expect(ticks).toEqual([0, 0, 1, 2, 3, 4]);
    expect(stageTick('queued')).toBeNull();
    expect(stageTick(undefined)).toBeNull();
  });

  it('re-inks the spans already passed, never more than three', () => {
    expect(doneSpans('forensics')).toBe(0);
    expect(doneSpans('same-place')).toBe(1);
    expect(doneSpans('claim')).toBe(3);
    expect(doneSpans('deciding', { samePlace: 'yes' })).toBe(3);
    expect(doneSpans(null)).toBe(0);
  });

  it('traces the before photo only while the same-place answer is coming', () => {
    expect(traceOn('forensics', {})).toBe(false);
    expect(traceOn('same-place', {})).toBe(true);
    expect(traceOn('same-place', { samePlace: 'yes' })).toBe(false);
    expect(traceOn('fixed', {})).toBe(false);
  });

  it('marks the after print from the fixed stage and inks it to the answer', () => {
    expect(afterMark('same-place', {})).toBeNull();
    expect(afterMark('fixed', {})).toEqual({ kind: 'pending', label: 'Checking here' });
    expect(afterMark('claim', { defectResolved: 'no' })).toEqual({ kind: 'fail', label: null });
    expect(afterMark('deciding', { defectResolved: 'yes' })).toEqual({ kind: 'pass', label: null });
    expect(afterMark('deciding', { defectResolved: 'uncertain' }).kind).toBe('uncertain');
  });

  it('draws nothing on the after print when the close-up check is not running (review #97)', () => {
    // A decisive "no" (confidence >= 60) goes straight to deciding: no close-up, no brackets.
    expect(afterMark('deciding', { samePlace: 'no', samePlaceConfidence: 85 })).toBeNull();
    expect(afterMark('deciding', {})).toBeNull();
    // A low-confidence "no" moves on to fixed and the close-up runs, so the brackets show and ink (review #97).
    expect(afterMark('fixed', { samePlace: 'no', samePlaceConfidence: 40 })).toEqual({ kind: 'pending', label: 'Checking here' });
    expect(afterMark('deciding', { samePlace: 'no', samePlaceConfidence: 40, defectResolved: 'yes' })?.kind).not.toBe('pending');
  });

  it('draws nothing on the after print when a photo check stopped the run', () => {
    expect(afterMark('deciding', { forensics: { hard: true } })).toBeNull();
  });

  it('keeps the pending brackets when the close-up ran but errored or timed out (post-merge review on #126)', () => {
    expect(afterMark('deciding', { forensics: { hard: false }, samePlace: 'yes' })).toEqual({ kind: 'pending', label: 'Checking here' });
    expect(afterMark('deciding', { samePlace: 'no', samePlaceConfidence: DECISIVE_NO_CONFIDENCE - 1 })?.kind).toBe('pending');
    expect(afterMark('deciding', { samePlace: 'no', samePlaceConfidence: DECISIVE_NO_CONFIDENCE })).toBeNull();
  });

  it('holds the ruler on the photo checks when the run stopped there (post-merge review on #126)', () => {
    // Hard photo-check flag, or no API key: forensics jumps straight to deciding with no same-place answer.
    expect(rulerTick('deciding', { forensics: { hard: true } })).toBe(0);
    expect(rulerTick('deciding', { forensics: { hard: false } })).toBe(0);
    expect(doneSpans('deciding', { forensics: { hard: true } })).toBe(0);
    // A normal run still reaches the last tick.
    expect(rulerTick('deciding', { samePlace: 'yes', defectResolved: 'yes' })).toBe(4);
    expect(doneSpans('deciding', { samePlace: 'yes' })).toBe(3);
    expect(rulerTick('fixed', {})).toBe(2);
  });
});
