import { describe, it, expect } from 'vitest';
import { normalizeCaseId } from '../src/resolvers/sampleData.js';

describe('normalizeCaseId', () => {
  it('returns a valid id unchanged', () => {
    expect(normalizeCaseId('leaky-pipe-2')).toBe('leaky-pipe-2');
  });

  it('trims and lowercases', () => {
    expect(normalizeCaseId('  Leaky-Pipe ')).toBe('leaky-pipe');
  });

  it('accepts a single character and the 41 character limit', () => {
    expect(normalizeCaseId('a')).toBe('a');
    const longest = 'a' + 'b'.repeat(40);
    expect(normalizeCaseId(longest)).toBe(longest);
  });

  it('rejects ids over 41 characters', () => {
    expect(() => normalizeCaseId('a' + 'b'.repeat(41))).toThrow("That isn't one of Ghostline's samples.");
  });

  it('rejects an id that starts with a dash', () => {
    expect(() => normalizeCaseId('-pipe')).toThrow("That isn't one of Ghostline's samples.");
  });

  it('rejects spaces, slashes and other symbols', () => {
    for (const bad of ['leaky pipe', '../etc', 'pipe_1', 'pipe.png']) {
      expect(() => normalizeCaseId(bad)).toThrow("That isn't one of Ghostline's samples.");
    }
  });

  it('rejects empty, null and undefined', () => {
    expect(() => normalizeCaseId('')).toThrow();
    expect(() => normalizeCaseId(null)).toThrow();
    expect(() => normalizeCaseId(undefined)).toThrow();
  });

  it('turns a number into a string id', () => {
    expect(normalizeCaseId(42)).toBe('42');
  });
});
