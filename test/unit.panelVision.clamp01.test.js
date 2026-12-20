import { describe, it, expect } from 'vitest';
import { clamp01 } from '../static/panel/src/lib/vision.js';

describe('clamp01 (static/panel/src/lib/vision.js)', () => {
  it('keeps values inside 0 to 1, including the ends', () => {
    expect(clamp01(0)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(1)).toBe(1);
  });

  it('clamps values outside the range', () => {
    expect(clamp01(-0.1)).toBe(0);
    expect(clamp01(-50)).toBe(0);
    expect(clamp01(1.0001)).toBe(1);
    expect(clamp01(7)).toBe(1);
  });

  it('treats NaN and infinities as 0', () => {
    expect(clamp01(NaN)).toBe(0);
    expect(clamp01(Infinity)).toBe(0);
    expect(clamp01(-Infinity)).toBe(0);
  });

  it('treats non-numbers as 0, without coercing strings', () => {
    expect(clamp01('0.5')).toBe(0);
    expect(clamp01(undefined)).toBe(0);
    expect(clamp01(null)).toBe(0);
  });
});
