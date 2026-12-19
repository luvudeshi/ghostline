import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { monthKey } = await import('../src/settings.js');

describe('monthKey', () => {
  it('formats a date as YYYY-MM', () => {
    expect(monthKey(new Date('2026-12-19T10:00:00Z'))).toBe('2026-12');
  });

  it('pads single-digit months with a zero', () => {
    expect(monthKey(new Date('2026-01-05T00:00:00Z'))).toBe('2026-01');
    expect(monthKey(new Date('2026-09-30T00:00:00Z'))).toBe('2026-09');
  });

  it('uses UTC at the end of a month', () => {
    expect(monthKey(new Date('2026-01-31T23:59:59.999Z'))).toBe('2026-01');
    expect(monthKey(new Date('2026-02-01T00:00:00.000Z'))).toBe('2026-02');
  });

  it('uses UTC when a local offset would land in another month', () => {
    expect(monthKey(new Date('2026-03-01T02:00:00+05:00'))).toBe('2026-02');
  });

  it('rolls over the year in December and January', () => {
    expect(monthKey(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12');
    expect(monthKey(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01');
  });

  it('defaults to the current month', () => {
    expect(monthKey()).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });
});
