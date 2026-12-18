import { describe, expect, it } from 'vitest';
import { afterMark, doneSpans, stageTick, traceOn } from '../static/panel/src/lib/verifyMarks.js';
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
    expect(doneSpans('deciding')).toBe(3);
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
});
