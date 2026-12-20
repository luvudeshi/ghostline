import { describe, expect, it } from 'vitest';
import { combine } from '../src/pipeline/verdict.js';
import { splitReasons } from '../static/panel/src/lib/reasons.js';

// The panel's stamp and "Why" list from real verdict reasons: combine()'s lines, then the analyze.js notes.
const CERTAINTY = /\((?:sure|fairly sure|unsure), \d+%\)/i;
const withNotes = (combined, notes) => ({ ...combined, reasons: [...combined.reasons, ...notes] });

const NOTES = {
  same: 'Same place? Same chilled water pipe, valve and asset tag CHW-PR-112.',
  fixed: 'Fixed? The joint has a new clamp and the wall below it is dry.',
  claim: 'Matches the comment? A new clamp is fitted, as the comment says.',
};

function check(v, flags = []) {
  const { lead, why } = splitReasons(v.reasons, v.verdict, flags);
  expect(lead).toBeTruthy();
  expect(lead).not.toMatch(CERTAINTY);
  expect(why).not.toContain(lead);
  // The lead is a sentence (#judge1 J5); the line it came from is not repeated in Why without its full stop.
  expect(lead).toMatch(/[.!?\u2026]$/);
  expect(why).not.toContain(lead.replace(/\.$/, ''));
  for (const r of why) expect(r).not.toMatch(CERTAINTY);
  return { lead, why };
}

describe('splitReasons (panel stamp and Why)', () => {
  it('pass: leads with what the model saw, no number, and Why keeps the other notes', () => {
    const v = withNotes(
      combine({ samePlace: 'yes', samePlaceConfidence: 93, defectResolved: 'yes', resolvedConfidence: 91, claimSupported: 'yes', claimConfidence: 95 }),
      [NOTES.same, NOTES.fixed, NOTES.claim],
    );
    expect(v.verdict).toBe('pass');
    const { lead, why } = check(v);
    expect(lead).toBe('The joint has a new clamp and the wall below it is dry.');
    expect(lead).not.toMatch(/%/);
    expect(why).toEqual(['Same chilled water pipe, valve and asset tag CHW-PR-112.', 'A new clamp is fitted, as the comment says.']);
  });

  it('fail, still broken: the Fixed? note leads', () => {
    const v = withNotes(
      combine({ samePlace: 'yes', samePlaceConfidence: 90, defectResolved: 'no', resolvedConfidence: 88, claimSupported: 'no', claimConfidence: 80 }),
      [NOTES.same, 'Fixed? Water still runs down the wall below the clamp.', NOTES.claim],
    );
    expect(v.verdict).toBe('fail');
    const { lead, why } = check(v);
    expect(lead).toBe('Water still runs down the wall below the clamp.');
    expect(lead).not.toMatch(/%/);
    expect(why).toHaveLength(2);
  });

  it('fail, different place: the Same place? note leads', () => {
    const v = withNotes(combine({ samePlace: 'no', samePlaceConfidence: 90, defectResolved: 'uncertain' }), [
      'Same place? A different pipe: the asset tag reads CHW-PR-140.',
    ]);
    expect(v.verdict).toBe('fail');
    const { lead, why } = check(v);
    expect(lead).toBe('A different pipe: the asset tag reads CHW-PR-140.');
    expect(why).toEqual([]);
  });

  it('fail on a hard photo check: the photo-check sentence leads, without repeating the flags in Why', () => {
    const flags = [
      { code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' },
      { code: 'no_exif', hard: false, detail: "The after photo has no capture time or location, so Ghostline can't date it." },
    ];
    const v = combine({ flags });
    expect(v.verdict).toBe('fail');
    const { lead, why } = check(v, flags);
    expect(lead).toBe('The after photo is the same picture as the before photo.');
    expect(why).toEqual([]);
  });

  it('uncertain: leads with what kept it from passing; notes go to Why, photo-check sentences do not', () => {
    const flags = [
      { code: 'gps_mismatch', hard: false, detail: 'The after photo was taken 140 m from the before photo. Ghostline allows up to 100 m.' },
      { code: 'low_alignment', hard: false, detail: 'alignment 0.31' },
    ];
    const v = withNotes(
      combine({ flags, samePlace: 'yes', samePlaceConfidence: 80, defectResolved: 'uncertain', resolvedConfidence: 40, claimSupported: 'uncertain' }),
      [NOTES.same, 'Fixed? Too dark to see the wall below the joint.'],
    );
    expect(v.verdict).toBe('uncertain');
    const { lead, why } = check(v, flags);
    expect(lead).toBe("Ghostline can't tell if the reported problem is fixed.");
    expect(lead).not.toMatch(/%/);
    expect(why).toContain('Too dark to see the wall below the joint.');
    expect(why.some((r) => r.includes('140 m'))).toBe(false);
    expect(why.some((r) => r.includes('alignment 0.31'))).toBe(false);
    // Lines that only restate an Unsure answer or the photo-checks count stay out of Why.
    expect(why.some((r) => r.startsWith("Ghostline can't tell"))).toBe(false);
    expect(why.some((r) => /photo checks found something/.test(r))).toBe(false);
  });

  it('uncertain below the project threshold: the certainty number stays out of the lead', () => {
    const v = combine({ samePlace: 'yes', samePlaceConfidence: 80, defectResolved: 'yes', resolvedConfidence: 81, claimSupported: 'yes', claimConfidence: 90, threshold: 85 });
    expect(v.verdict).toBe('uncertain');
    const { lead } = check(v);
    expect(lead).toBe('Ghostline is fairly sure, but this project needs 85% to verify a fix.');
  });

  it('older verdicts without notes still lead with a sentence, and nothing at all gives null', () => {
    expect(splitReasons(['The after photo shows the same place (sure, 93%)', 'The reported problem is gone (sure, 91%)'], 'pass')).toEqual({
      lead: 'The after photo shows the same place.',
      why: [],
    });
    // A line that already ends a sentence keeps its own punctuation.
    expect(splitReasons(['Too dark to tell.'], 'uncertain').lead).toBe('Too dark to tell.');
    expect(splitReasons(['Is the clamp new?'], 'uncertain').lead).toBe('Is the clamp new?');
    expect(splitReasons(['The tag reads \u201cOK.\u201d'], 'uncertain').lead).toBe('The tag reads \u201cOK.\u201d');
    expect(splitReasons(['The clamp is new (see the tag.)'], 'uncertain').lead).toBe('The clamp is new (see the tag.)');
    expect(splitReasons([], 'pass')).toEqual({ lead: null, why: [] });
    expect(splitReasons(undefined)).toEqual({ lead: null, why: [] });
  });
});
