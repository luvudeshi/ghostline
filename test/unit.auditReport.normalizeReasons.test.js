import { describe, it, expect } from 'vitest';
import { normalizeReasons } from '../static/audit/src/lib/report.js';

describe('normalizeReasons (static/audit/src/lib/report.js)', () => {
  it('keeps an array, dropping empty entries and turning the rest into strings', () => {
    expect(normalizeReasons(['Crack still visible', '', null, 0, 42, undefined])).toEqual(['Crack still visible', '42']);
  });

  it('parses a JSON-encoded array from a SQL column', () => {
    expect(normalizeReasons('["Leak fixed","New seal"]')).toEqual(['Leak fixed', 'New seal']);
  });

  it('drops empty entries from a JSON-encoded array too', () => {
    expect(normalizeReasons('["", "Only one", null]')).toEqual(['Only one']);
  });

  it('treats a plain text string as one reason', () => {
    expect(normalizeReasons('The photo is too dark')).toEqual(['The photo is too dark']);
  });

  it('treats JSON that is not an array as plain text', () => {
    expect(normalizeReasons('{"a":1}')).toEqual(['{"a":1}']);
    expect(normalizeReasons('42')).toEqual(['42']);
  });

  it('returns an empty list for an empty string, null, undefined, numbers and objects', () => {
    expect(normalizeReasons('')).toEqual([]);
    expect(normalizeReasons(null)).toEqual([]);
    expect(normalizeReasons(undefined)).toEqual([]);
    expect(normalizeReasons(7)).toEqual([]);
    expect(normalizeReasons({ reason: 'x' })).toEqual([]);
  });
});
