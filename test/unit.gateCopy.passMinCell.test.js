// static/admin/src/lib/gateCopy.js passMinCell. New cases beyond test/ui-admin.gateCopy.test.js: null and
// undefined, the exact limits, custom and missing limits, and the full cell objects.
import { describe, it, expect } from 'vitest';
import { passMinCell } from '../static/admin/src/lib/gateCopy.js';

const LIMITS = { passMinConfidence: [50, 99] };

describe('passMinCell', () => {
  it('null and undefined read as not set', () => {
    const notSet = { value: 'Not set', sub: 'Reviewer decisions tune it per project', tone: null };
    expect(passMinCell(null, LIMITS)).toEqual(notSet);
    expect(passMinCell(undefined, LIMITS)).toEqual(notSet);
  });

  it('accepts the exact lower and upper limits', () => {
    expect(passMinCell(50, LIMITS)).toEqual({ value: '50% certainty', sub: 'Reviewer decisions tune it per project', tone: null });
    expect(passMinCell(99, LIMITS).value).toBe('99% certainty');
  });

  it('rejects one past each limit', () => {
    expect(passMinCell(100, LIMITS).tone).toBe('fail');
    expect(passMinCell(49, LIMITS).tone).toBe('fail');
  });

  it('uses 50 to 99 when no limits are given', () => {
    expect(passMinCell(70).value).toBe('70% certainty');
    expect(passMinCell(70, {}).value).toBe('70% certainty');
    expect(passMinCell(100, null)).toEqual({ value: 'Needs a fix', sub: 'Enter a whole number from 50 to 99', tone: 'fail' });
  });

  it('follows custom limits, in the value and the hint', () => {
    const custom = { passMinConfidence: [60, 90] };
    expect(passMinCell(60, custom).value).toBe('60% certainty');
    expect(passMinCell(55, custom).sub).toBe('Enter a whole number from 60 to 90');
    expect(passMinCell(91, custom).value).toBe('Needs a fix');
  });

  it('normalizes a number written with a decimal zero', () => {
    expect(passMinCell('70.0', LIMITS).value).toBe('70% certainty');
  });
});
