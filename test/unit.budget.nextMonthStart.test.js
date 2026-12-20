// static/admin/src/lib/budget.js nextMonthStart. New cases beyond test/ui-admin.budget.test.js: every
// month boundary, the year rollover, and the input shapes that give null.
import { describe, it, expect } from 'vitest';
import { nextMonthStart } from '../static/admin/src/lib/budget.js';

describe('nextMonthStart', () => {
  it('gives the first of the following month', () => {
    expect(nextMonthStart('2027-01')).toBe('February 1');
    expect(nextMonthStart('2027-06')).toBe('July 1');
    expect(nextMonthStart('2027-11')).toBe('December 1');
  });

  it('rolls December over to January', () => {
    expect(nextMonthStart('2026-12')).toBe('January 1');
    expect(nextMonthStart('1999-12')).toBe('January 1');
  });

  it('names every month in turn', () => {
    const names = ['February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January'];
    for (let m = 1; m <= 12; m++) {
      expect(nextMonthStart(`2028-${String(m).padStart(2, '0')}`)).toBe(`${names[m - 1]} 1`);
    }
  });

  it('is null for missing input', () => {
    expect(nextMonthStart()).toBeNull();
    expect(nextMonthStart(null)).toBeNull();
    expect(nextMonthStart('')).toBeNull();
  });

  it('is null for other date shapes', () => {
    expect(nextMonthStart('2026-1')).toBeNull();
    expect(nextMonthStart('2026-12-01')).toBeNull();
    expect(nextMonthStart('26-12')).toBeNull();
    expect(nextMonthStart(' 2026-12')).toBeNull();
    expect(nextMonthStart(202612)).toBeNull();
  });
});
