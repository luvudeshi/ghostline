import { describe, it, expect } from 'vitest';
import { headlineOf } from '../src/confluence/report.js';

describe('headlineOf', () => {
  it('returns zeros for no input', () => {
    expect(headlineOf()).toEqual({ counts: { pass: 0, fail: 0, uncertain: 0, skipped: 0 }, judged: 0, rate: 0, upper: 0 });
  });

  it('works out judged, rate and upper bound from the summary counts', () => {
    const h = headlineOf({ counts: { pass: 6, fail: 2, uncertain: 2, skipped: 5 } });
    expect(h.judged).toBe(10);
    expect(h.rate).toBe(0.2);
    expect(h.upper).toBe(0.4);
    expect(h.counts.skipped).toBe(5);
  });

  it('falls back to the run counts when the summary has none', () => {
    const h = headlineOf({}, { counts: { pass: 3, fail: 1 } });
    expect(h.counts).toEqual({ pass: 3, fail: 1, uncertain: 0, skipped: 0 });
    expect(h.judged).toBe(4);
    expect(h.rate).toBe(0.25);
    expect(h.upper).toBe(0.25);
  });

  it('prefers summary counts over run counts', () => {
    const h = headlineOf({ counts: { fail: 1 } }, { counts: { fail: 9 } });
    expect(h.counts.fail).toBe(1);
  });

  it('uses the stored judged, rate and upper bound when given', () => {
    const h = headlineOf({ judged: '8', stillBrokenRate: 0.5, stillBrokenUpperBound: 0.75, counts: { pass: 1 } });
    expect(h.judged).toBe(8);
    expect(h.rate).toBe(0.5);
    expect(h.upper).toBe(0.75);
  });

  it('turns a non-numeric stored rate into 0', () => {
    const h = headlineOf({ stillBrokenRate: 'n/a', stillBrokenUpperBound: null, counts: { fail: 1, uncertain: 1 } });
    expect(h.rate).toBe(0);
    expect(h.upper).toBe(1);
  });

  it('accepts a null run', () => {
    expect(headlineOf({}, null).judged).toBe(0);
  });
});
