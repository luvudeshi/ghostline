import { describe, it, expect } from 'vitest';
import { combine, describeFlag, DECISIVE_NO_CONFIDENCE, HARD_FLAG_CONFIDENCE } from '../src/pipeline/verdict.js';
import { FLAGS, THRESHOLDS } from '../src/contracts.js';

const flag = (f, detail = '') => ({ code: f.code, hard: f.hard, detail });
const allYes = {
  samePlace: 'yes',
  samePlaceConfidence: 90,
  defectResolved: 'yes',
  resolvedConfidence: 85,
  claimSupported: 'yes',
  claimConfidence: 80,
};

describe('combine() truth table', () => {
  it('rule 1: any hard flag fails with confidence 95 even if the model says pass', () => {
    const r = combine({ ...allYes, flags: [flag(FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE, 'matches FAC-3')] });
    expect(r.verdict).toBe('fail');
    expect(r.confidence).toBe(HARD_FLAG_CONFIDENCE);
    expect(r.reasons[0]).toMatch(/reused/);
    expect(r.reasons[0]).toMatch(/FAC-3/);
  });

  it('rule 1 beats modelAvailable=false', () => {
    const r = combine({ flags: [flag(FLAGS.AFTER_IDENTICAL_TO_BEFORE)], modelAvailable: false });
    expect(r.verdict).toBe('fail');
  });

  it('rule 2: model unavailable -> uncertain with the standard reason', () => {
    const r = combine({ ...allYes, modelAvailable: false, flags: [flag(FLAGS.NO_EXIF)] });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe('AI analysis unavailable');
    expect(r.reasons.some((x) => /metadata/.test(x))).toBe(true);
  });

  it('rule 3: different place with decisive confidence fails', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: DECISIVE_NO_CONFIDENCE });
    expect(r).toMatchObject({ verdict: 'fail', confidence: 60 });
    expect(r.reasons[0]).toMatch(/same place/);
  });

  it('rule 3 below the decisive confidence -> uncertain', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: 59 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toMatch(/different place/);
  });

  it('rule 4: defect still visible with decisive confidence fails', () => {
    const r = combine({ ...allYes, defectResolved: 'no', resolvedConfidence: 88 });
    expect(r).toMatchObject({ verdict: 'fail', confidence: 88 });
    expect(r.reasons[0]).toMatch(/still visible/);
  });

  it('rule 4 below the decisive confidence -> uncertain', () => {
    const r = combine({ ...allYes, defectResolved: 'no', resolvedConfidence: 40 });
    expect(r.verdict).toBe('uncertain');
  });

  it('rule 3 is checked before rule 4', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: 70, defectResolved: 'no', resolvedConfidence: 99 });
    expect(r.confidence).toBe(70);
    expect(r.reasons[0]).toMatch(/same place/);
  });

  it('rule 5: all yes above threshold passes with min confidence', () => {
    const r = combine(allYes);
    expect(r).toMatchObject({ verdict: 'pass', confidence: 80 });
    expect(r.reasons).toHaveLength(3);
  });

  it('rule 5 allows exactly one soft flag', () => {
    const one = combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF)] });
    expect(one.verdict).toBe('pass');
    expect(one.reasons.some((x) => /metadata/.test(x))).toBe(true);
    const two = combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF), flag(FLAGS.GPS_MISMATCH, '300 m')] });
    expect(two.verdict).toBe('uncertain');
    expect(two.reasons.some((x) => /2 photo metadata warnings/.test(x))).toBe(true);
  });

  it('rule 5 respects the calibrated threshold', () => {
    expect(combine({ ...allYes, threshold: 80 }).verdict).toBe('pass');
    const r = combine({ ...allYes, threshold: 81 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons.join(' ')).toMatch(/below this project's pass threshold of 81%/);
    expect(combine(allYes).confidence).toBeGreaterThanOrEqual(THRESHOLDS.PASS_MIN_CONFIDENCE);
  });

  it('claim not supported with everything else yes -> uncertain with the claim reason', () => {
    const r = combine({ ...allYes, claimSupported: 'no', claimConfidence: 90 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe("photo doesn't support the resolution claim");
  });

  it('uncertain answers -> uncertain with explanations', () => {
    const r = combine({ ...allYes, samePlace: 'uncertain', defectResolved: 'uncertain', claimSupported: 'uncertain' });
    expect(r.verdict).toBe('uncertain');
    expect(r.confidence).toBe(0);
    expect(r.reasons).toEqual(
      expect.arrayContaining([
        'Could not confirm the after photo shows the same place',
        'Could not confirm the defect is resolved',
        'Could not confirm the resolution comment from the photo',
      ]),
    );
  });

  it('claimApplicable=false waives the claim answer for a pass', () => {
    const r = combine({ ...allYes, claimSupported: 'uncertain', claimConfidence: 0, claimApplicable: false });
    expect(r).toMatchObject({ verdict: 'pass', confidence: 85 });
    expect(r.reasons.join(' ')).not.toMatch(/resolution comment/);
  });

  it('claimApplicable=false still never passes on an explicit claim contradiction', () => {
    const r = combine({ ...allYes, claimSupported: 'no', claimApplicable: false });
    expect(r.verdict).toBe('uncertain');
  });

  it('garbage inputs are normalised, never throw', () => {
    const r = combine({ samePlace: 'maybe', samePlaceConfidence: 'abc', defectResolved: null, flags: null });
    expect(r.verdict).toBe('uncertain');
    expect(combine().verdict).toBe('uncertain');
  });
});

describe('describeFlag', () => {
  it('includes detail', () => {
    expect(describeFlag({ code: 'gps_mismatch', hard: false, detail: '412 m apart' })).toMatch(/412 m apart/);
    expect(describeFlag({ code: 'something_new', hard: false })).toMatch(/something_new/);
  });
});
