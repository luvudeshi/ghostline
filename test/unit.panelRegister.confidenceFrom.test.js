import { describe, it, expect } from 'vitest';
import { confidenceFrom } from '../static/panel/src/lib/register.js';

describe('confidenceFrom (static/panel/src/lib/register.js)', () => {
  it('is 1 when correlation, overlap and tiles are all at or above the top of their ramps', () => {
    expect(confidenceFrom(0.6, 0.75)).toBe(1);
    expect(confidenceFrom(0.95, 1, { ratio: 0.9, textured: 40 })).toBe(1);
  });

  it('is 0 at or below the bottom of the correlation ramp (0.3)', () => {
    expect(confidenceFrom(0.3, 1)).toBe(0);
    expect(confidenceFrom(0.1, 1)).toBe(0);
  });

  it('is 0 at or below the bottom of the overlap ramp (0.45)', () => {
    expect(confidenceFrom(1, 0.45)).toBe(0);
  });

  it('crosses 0.5 halfway up each ramp', () => {
    expect(confidenceFrom(0.45, 0.75)).toBe(0.5);
    expect(confidenceFrom(1, 0.6)).toBe(0.5);
    expect(confidenceFrom(1, 1, { ratio: 0.45, textured: 4 })).toBe(0.5);
  });

  it('takes the weaker of correlation and tile agreement, then scales by overlap', () => {
    expect(confidenceFrom(0.45, 0.6, { ratio: 0.6, textured: 20 })).toBe(0.25);
    expect(confidenceFrom(1, 0.6, { ratio: 0.45, textured: 20 })).toBe(0.25);
  });

  it('gives 0 when fewer than 4 tiles are textured', () => {
    expect(confidenceFrom(1, 1, { ratio: 1, textured: 3 })).toBe(0);
  });

  it('rounds to 3 decimals', () => {
    expect(confidenceFrom(0.4, 1)).toBe(0.333);
  });

  it('treats a NaN correlation as no confidence', () => {
    expect(confidenceFrom(NaN, 1)).toBe(0);
  });
});
