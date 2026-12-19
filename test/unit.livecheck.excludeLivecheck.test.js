// Edge cases for excludeLivecheck not covered in test/livecheck.test.js: empty input, trimming,
// lowercase keywords, and words that only contain the letters OR.
import { describe, it, expect } from 'vitest';
import { NOT_LIVECHECK_JQL } from '../src/contracts.js';
import { excludeLivecheck } from '../src/pipeline/livecheck.js';

describe('excludeLivecheck edge cases', () => {
  it('returns the bare exclusion for empty, blank, null and undefined input', () => {
    expect(excludeLivecheck('')).toBe(NOT_LIVECHECK_JQL);
    expect(excludeLivecheck('   ')).toBe(NOT_LIVECHECK_JQL);
    expect(excludeLivecheck(null)).toBe(NOT_LIVECHECK_JQL);
    expect(excludeLivecheck(undefined)).toBe(NOT_LIVECHECK_JQL);
  });

  it('trims spaces around the filter and the ORDER BY', () => {
    expect(excludeLivecheck('  project = "FAC"   ORDER BY key  ')).toBe(`project = "FAC" AND ${NOT_LIVECHECK_JQL} ORDER BY key`);
  });

  it('finds a lowercase order by', () => {
    expect(excludeLivecheck('project = "FAC" order by created')).toBe(`project = "FAC" AND ${NOT_LIVECHECK_JQL} order by created`);
  });

  it('parenthesises a lowercase or', () => {
    expect(excludeLivecheck('project = A or project = B')).toBe(`(project = A or project = B) AND ${NOT_LIVECHECK_JQL}`);
  });

  it('does not parenthesise words that only contain OR', () => {
    expect(excludeLivecheck('project = ORG AND status = "Done"')).toBe(`project = ORG AND status = "Done" AND ${NOT_LIVECHECK_JQL}`);
  });

  it('accepts a number and turns it into text', () => {
    expect(excludeLivecheck(5)).toBe(`5 AND ${NOT_LIVECHECK_JQL}`);
  });
});
