import { describe, it, expect } from 'vitest';
import { agoWords } from '../static/audit/src/components/copy.js';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const ago = (sec) => new Date(NOW - sec * 1000).toISOString();

describe('agoWords (static/audit/src/components/copy.js)', () => {
  it('returns an empty string for missing or unreadable dates', () => {
    expect(agoWords(null, NOW)).toBe('');
    expect(agoWords('', NOW)).toBe('');
    expect(agoWords('not a date', NOW)).toBe('');
  });

  it('says just now under 45 seconds, and for future times', () => {
    expect(agoWords(ago(0), NOW)).toBe('just now');
    expect(agoWords(ago(44), NOW)).toBe('just now');
    expect(agoWords(ago(-600), NOW)).toBe('just now');
  });

  it('counts minutes from 45 seconds, rounding to the nearest minute', () => {
    expect(agoWords(ago(45), NOW)).toBe('1 minute ago');
    expect(agoWords(ago(89), NOW)).toBe('1 minute ago');
    expect(agoWords(ago(90), NOW)).toBe('2 minutes ago');
    expect(agoWords(ago(3569), NOW)).toBe('59 minutes ago');
  });

  it('switches to hours once the minutes round to 60', () => {
    expect(agoWords(ago(3570), NOW)).toBe('1 hour ago');
    expect(agoWords(ago(5 * 3600), NOW)).toBe('5 hours ago');
  });

  it('switches to days once the hours round to 24', () => {
    expect(agoWords(ago(23.5 * 3600), NOW)).toBe('1 day ago');
    expect(agoWords(ago(41 * 86400), NOW)).toBe('41 days ago');
  });
});
