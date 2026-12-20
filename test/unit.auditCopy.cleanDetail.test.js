import { describe, it, expect } from 'vitest';
import { cleanDetail } from '../static/audit/src/components/copy.js';

describe('cleanDetail (static/audit/src/components/copy.js)', () => {
  it('returns an empty string for missing detail', () => {
    expect(cleanDetail(undefined)).toBe('');
    expect(cleanDetail(null)).toBe('');
    expect(cleanDetail('')).toBe('');
  });

  it('keeps plain human text as it is, trimmed', () => {
    expect(cleanDetail('  Taken 3 km away.  ')).toBe('Taken 3 km away.');
  });

  it('drops a bracketed hash distance, with or without "perceptual", in any case', () => {
    expect(cleanDetail('Matches FAC-2 (hash distance 2)')).toBe('Matches FAC-2');
    expect(cleanDetail('Matches FAC-2 (perceptual hash distance 5)')).toBe('Matches FAC-2');
    expect(cleanDetail('Same as FAC-1. (Hash Distance 0)')).toBe('Same as FAC-1.');
  });

  it('drops an unbracketed "perceptual hash distance N"', () => {
    expect(cleanDetail('perceptual hash distance 4 matches FAC-9')).toBe('matches FAC-9');
  });

  it('drops the byte-identical note', () => {
    expect(cleanDetail('Same file as the before photo (byte-identical image)')).toBe('Same file as the before photo');
  });

  it('shows nothing when only punctuation is left after stripping', () => {
    expect(cleanDetail('. (hash distance 0)')).toBe('');
    expect(cleanDetail(' , ; ')).toBe('');
  });

  it('turns a non-string detail into text', () => {
    expect(cleanDetail(42)).toBe('42');
  });
});
