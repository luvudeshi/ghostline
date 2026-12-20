import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { laterIso } = await import('../src/settings.js');

describe('laterIso', () => {
  it('returns the later of two valid times, whichever side it is on', () => {
    expect(laterIso('2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')).toBe('2026-03-01T00:00:00.000Z');
    expect(laterIso('2026-03-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')).toBe('2026-03-01T00:00:00.000Z');
  });

  it('returns the first argument when both are the same instant', () => {
    expect(laterIso('2026-01-01T00:00:00Z', '2026-01-01T00:00:00.000Z')).toBe('2026-01-01T00:00:00Z');
  });

  it('compares instants, not text, across time zones', () => {
    expect(laterIso('2026-01-01T10:00:00+05:00', '2026-01-01T06:00:00Z')).toBe('2026-01-01T06:00:00Z');
  });

  it('returns the valid one when the other is missing or invalid', () => {
    expect(laterIso(null, '2026-01-01T00:00:00Z')).toBe('2026-01-01T00:00:00Z');
    expect(laterIso('not a date', '2026-01-01T00:00:00Z')).toBe('2026-01-01T00:00:00Z');
    expect(laterIso('2026-01-01T00:00:00Z', undefined)).toBe('2026-01-01T00:00:00Z');
    expect(laterIso('2026-01-01T00:00:00Z', '')).toBe('2026-01-01T00:00:00Z');
  });

  it('ignores non-string times such as numbers and Dates', () => {
    expect(laterIso(Date.parse('2027-01-01T00:00:00Z'), '2026-01-01T00:00:00Z')).toBe('2026-01-01T00:00:00Z');
    expect(laterIso('2026-01-01T00:00:00Z', new Date('2027-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00Z');
  });

  it('returns null when neither time is valid', () => {
    expect(laterIso(undefined, undefined)).toBeNull();
    expect(laterIso('nope', 'never')).toBeNull();
  });
});
