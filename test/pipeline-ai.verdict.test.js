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
    expect(r.reasons[0]).toBe('The after photo is already attached to another work item (matches FAC-3)');
  });

  it('rule 1 beats modelAvailable=false', () => {
    const r = combine({ flags: [flag(FLAGS.AFTER_IDENTICAL_TO_BEFORE)], modelAvailable: false });
    expect(r.verdict).toBe('fail');
  });

  it('rule 2: model unavailable -> uncertain with the standard reason', () => {
    const r = combine({ ...allYes, modelAvailable: false, flags: [flag(FLAGS.NO_EXIF)] });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe('The visual check is unavailable right now, so a reviewer will decide');
    expect(r.reasons).toContain("The after photo has no capture time, so Ghostline can't date it");
  });

  it('rule 3: different place with decisive confidence fails', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: DECISIVE_NO_CONFIDENCE });
    expect(r).toMatchObject({ verdict: 'fail', confidence: 60 });
    expect(r.reasons[0]).toBe('The after photo shows a different place (fairly sure, 60%)');
  });

  it('rule 3 below the decisive confidence -> uncertain', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: 59 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe('The after photo may show a different place (unsure, 59%)');
  });

  it('rule 4: defect still visible with decisive confidence fails', () => {
    const r = combine({ ...allYes, defectResolved: 'no', resolvedConfidence: 88 });
    expect(r).toMatchObject({ verdict: 'fail', confidence: 88 });
    expect(r.reasons[0]).toBe('The reported problem is still visible in the after photo (sure, 88%)');
  });

  it('rule 4 below the decisive confidence -> uncertain', () => {
    const r = combine({ ...allYes, defectResolved: 'no', resolvedConfidence: 40 });
    expect(r.verdict).toBe('uncertain');
  });

  it('rule 3 is checked before rule 4', () => {
    const r = combine({ ...allYes, samePlace: 'no', samePlaceConfidence: 70, defectResolved: 'no', resolvedConfidence: 99 });
    expect(r.confidence).toBe(70);
    expect(r.reasons[0]).toBe('The after photo shows a different place (fairly sure, 70%)');
  });

  it('rule 5: all yes above threshold passes with min confidence', () => {
    const r = combine(allYes);
    expect(r).toMatchObject({ verdict: 'pass', confidence: 80 });
    expect(r.reasons).toEqual([
      'The after photo shows the same place (sure, 90%)',
      'The reported problem is gone (sure, 85%)',
      'The after photo matches the comment (fairly sure, 80%)',
    ]);
  });

  it('rule 5 allows exactly one soft flag', () => {
    const one = combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF)] });
    expect(one.verdict).toBe('pass');
    expect(one.reasons).toContain("The after photo has no capture time, so Ghostline can't date it");
    const two = combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF), flag(FLAGS.GPS_MISMATCH, '300 m')] });
    expect(two.verdict).toBe('uncertain');
    expect(two.reasons).toContain('2 photo checks found something a reviewer should look at');
  });

  it('with the hold setting off, no capture time is one soft flag and can still pass (#490)', () => {
    expect(combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF)], holdNoCaptureTime: false }).verdict).toBe('pass');
  });

  it('with the hold setting on, no capture time goes to Needs review (#490)', () => {
    const r = combine({ ...allYes, flags: [flag(FLAGS.NO_EXIF)], holdNoCaptureTime: true });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons).toContain("The after photo has no capture time, so Ghostline can't date it");
    expect(r.reasons).toContain('A reviewer should confirm when the after photo was taken');
  });

  it('the hold setting leaves photos with a capture time alone', () => {
    expect(combine({ ...allYes, flags: [], holdNoCaptureTime: true }).verdict).toBe('pass');
  });

  it('rule 5 respects the calibrated threshold', () => {
    expect(combine({ ...allYes, threshold: 80 }).verdict).toBe('pass');
    const r = combine({ ...allYes, threshold: 81 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons).toContain('Ghostline is fairly sure (80%), but this project needs 81% to verify a fix');
    expect(combine(allYes).confidence).toBeGreaterThanOrEqual(THRESHOLDS.PASS_MIN_CONFIDENCE);
  });

  it('claim not supported with everything else yes -> uncertain with the claim reason', () => {
    const r = combine({ ...allYes, claimSupported: 'no', claimConfidence: 90 });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe("The after photo doesn't match the comment");
  });

  it('uncertain answers -> uncertain with explanations', () => {
    const r = combine({ ...allYes, samePlace: 'uncertain', defectResolved: 'uncertain', claimSupported: 'uncertain' });
    expect(r.verdict).toBe('uncertain');
    expect(r.confidence).toBe(0);
    expect(r.reasons).toEqual(
      expect.arrayContaining([
        "Ghostline can't tell if the after photo shows the same place",
        "Ghostline can't tell if the reported problem is fixed",
        "Ghostline can't tell if the after photo matches the comment",
      ]),
    );
  });

  it('claimApplicable=false waives the claim answer for a pass', () => {
    const r = combine({ ...allYes, claimSupported: 'uncertain', claimConfidence: 0, claimApplicable: false });
    expect(r).toMatchObject({ verdict: 'pass', confidence: 85 });
    expect(r.reasons.join(' ')).not.toMatch(/comment/);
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

describe('combine() when the before photo does not show the problem (#501)', () => {
  it('never verifies on its own, however sure the answers are', () => {
    const r = combine({ ...allYes, defectVisible: 'no' });
    expect(r.verdict).toBe('uncertain');
    expect(r.reasons[0]).toBe("The before photo doesn't show the reported problem, so a reviewer will decide");
  });

  it('can still end in Not fixed', () => {
    expect(combine({ ...allYes, defectVisible: 'no', defectResolved: 'no', resolvedConfidence: 90 }).verdict).toBe('fail');
    expect(combine({ ...allYes, defectVisible: 'no', samePlace: 'no', samePlaceConfidence: 90 }).verdict).toBe('fail');
    expect(combine({ ...allYes, defectVisible: 'no', flags: [{ code: 'x', hard: true, detail: '' }] }).verdict).toBe('fail');
  });

  it("a problem that was seen, could not be made out, or was never recorded doesn't change the verdict", () => {
    for (const defectVisible of ['yes', 'uncertain', null, undefined]) expect(combine({ ...allYes, defectVisible }).verdict).toBe('pass');
  });
});

describe('describeFlag', () => {
  it('includes detail', () => {
    expect(describeFlag({ code: 'gps_mismatch', hard: false, detail: '412 m apart' })).toBe(
      'The after photo was taken far from where the before photo was taken (412 m apart)',
    );
    expect(describeFlag({ code: 'something_new', hard: false })).toBe('Photo check: something new');
  });
});
