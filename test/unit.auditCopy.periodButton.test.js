import { describe, it, expect } from 'vitest';
import { periodButton } from '../static/audit/src/components/copy.js';

describe('periodButton (static/audit/src/components/copy.js)', () => {
  it('says "1 year" for 365 days, as a number or a string', () => {
    expect(periodButton(365)).toBe('1 year');
    expect(periodButton('365')).toBe('1 year');
  });

  it('says the day count for other windows', () => {
    expect(periodButton(7)).toBe('7 days');
    expect(periodButton(30)).toBe('30 days');
    expect(periodButton('90')).toBe('90 days');
  });

  it('keeps 364 as days', () => {
    expect(periodButton(364)).toBe('364 days');
  });
});
