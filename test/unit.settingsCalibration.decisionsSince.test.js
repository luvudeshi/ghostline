import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));
vi.mock('../src/store/sql.js', () => ({ recentReviews: vi.fn(), computeCalibration: vi.fn() }));

const { decisionsSince } = await import('../src/settingsCalibration.js');

const d = (at) => ({ at, approved: true });

describe('decisionsSince edge cases', () => {
  it('returns every decision when there is no reset', () => {
    const list = [d('2026-01-01T00:00:00Z'), d('2026-06-01T00:00:00Z')];
    expect(decisionsSince(list, null)).toBe(list);
    expect(decisionsSince(list, '')).toBe(list);
  });

  it('returns every decision when the reset time is not a date', () => {
    const list = [d('2026-01-01T00:00:00Z')];
    expect(decisionsSince(list, 'yesterday')).toBe(list);
  });

  it('returns [] for null or undefined decisions', () => {
    expect(decisionsSince(null, null)).toEqual([]);
    expect(decisionsSince(undefined, '2026-01-01T00:00:00Z')).toEqual([]);
  });

  it('keeps a decision made exactly at the reset time', () => {
    const at = d('2026-06-01T00:00:00.000Z');
    expect(decisionsSince([at], '2026-06-01T00:00:00Z')).toEqual([at]);
  });

  it('drops a decision one millisecond before the reset', () => {
    expect(decisionsSince([d('2026-05-31T23:59:59.999Z')], '2026-06-01T00:00:00Z')).toEqual([]);
  });

  it('drops decisions with a missing or bad time once a reset is set', () => {
    expect(decisionsSince([{ approved: true }, d('soon'), null], '2026-06-01T00:00:00Z')).toEqual([]);
  });

  it('compares instants, not strings, across time zones', () => {
    const later = d('2026-06-01T03:00:00+02:00');
    expect(decisionsSince([later], '2026-06-01T00:00:00Z')).toEqual([later]);
  });
});
