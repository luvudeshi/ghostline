import { describe, it, expect } from 'vitest';
import { joinWords } from '../static/audit/src/components/copy.js';

describe('joinWords (static/audit/src/components/copy.js)', () => {
  it('returns an empty string for an empty list', () => {
    expect(joinWords([])).toBe('');
  });

  it('returns a single item as it is', () => {
    expect(joinWords(['FAC-1'])).toBe('FAC-1');
  });

  it('joins two items with "and"', () => {
    expect(joinWords(['FAC-1', 'FAC-2'])).toBe('FAC-1 and FAC-2');
  });

  it('uses commas and a final "and" for three or more', () => {
    expect(joinWords(['FAC-1', 'FAC-2', 'FAC-3'])).toBe('FAC-1, FAC-2 and FAC-3');
    expect(joinWords(['A', 'B', 'C', 'D'])).toBe('A, B, C and D');
  });

  it('skips empty and missing entries', () => {
    expect(joinWords(['FAC-1', null, '', 'FAC-2', undefined])).toBe('FAC-1 and FAC-2');
    expect(joinWords([null, ''])).toBe('');
  });
});
