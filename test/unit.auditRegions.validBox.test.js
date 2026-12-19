import { describe, it, expect } from 'vitest';
import { validBox, validSize } from '../static/audit/src/lib/regions.js';

describe('validBox (static/audit/src/lib/regions.js)', () => {
  it('returns a usable box as numbers', () => {
    expect(validBox({ x1: 10, y1: 20, x2: 30, y2: 40 })).toEqual({ x1: 10, y1: 20, x2: 30, y2: 40 });
  });

  it('turns numeric strings into numbers and drops extra keys', () => {
    expect(validBox({ x1: '1', y1: '2', x2: '3', y2: '4', label: 'crack' })).toEqual({ x1: 1, y1: 2, x2: 3, y2: 4 });
  });

  it('rejects a box with zero width or height', () => {
    expect(validBox({ x1: 5, y1: 0, x2: 5, y2: 10 })).toBeNull();
    expect(validBox({ x1: 0, y1: 5, x2: 10, y2: 5 })).toBeNull();
  });

  it('rejects a box whose corners are swapped', () => {
    expect(validBox({ x1: 30, y1: 20, x2: 10, y2: 40 })).toBeNull();
  });

  it('rejects missing or non-numeric corners', () => {
    expect(validBox({ x1: 0, y1: 0, x2: 10 })).toBeNull();
    expect(validBox({ x1: 0, y1: 0, x2: 'wide', y2: 10 })).toBeNull();
    expect(validBox({ x1: 0, y1: 0, x2: Infinity, y2: 10 })).toBeNull();
  });

  it('rejects null, undefined and non-objects', () => {
    expect(validBox(null)).toBeNull();
    expect(validBox(undefined)).toBeNull();
    expect(validBox('0,0,10,10')).toBeNull();
  });
});

describe('validSize (static/audit/src/lib/regions.js)', () => {
  it('returns a usable size, turning strings into numbers', () => {
    expect(validSize({ width: 640, height: 480 })).toEqual({ width: 640, height: 480 });
    expect(validSize({ width: '640', height: '480' })).toEqual({ width: 640, height: 480 });
  });

  it('rejects zero, negative and missing sides', () => {
    expect(validSize({ width: 0, height: 480 })).toBeNull();
    expect(validSize({ width: 640, height: -1 })).toBeNull();
    expect(validSize({ width: 640 })).toBeNull();
    expect(validSize(null)).toBeNull();
  });
});
