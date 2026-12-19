import { describe, it, expect } from 'vitest';
import { periodWords } from '../static/audit/src/components/copy.js';

describe('periodWords (static/audit/src/components/copy.js)', () => {
  it('says "the last year" for 365 days, as a number or a string', () => {
    expect(periodWords(365)).toBe('the last year');
    expect(periodWords('365')).toBe('the last year');
  });

  it('says the day count for other windows', () => {
    expect(periodWords(7)).toBe('the last 7 days');
    expect(periodWords(30)).toBe('the last 30 days');
    expect(periodWords('90')).toBe('the last 90 days');
  });

  it('does not round 364 or 366 up to a year', () => {
    expect(periodWords(364)).toBe('the last 364 days');
    expect(periodWords(366)).toBe('the last 366 days');
  });
});
