import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { forensicThresholds } = await import('../src/settings.js');

describe('forensicThresholds edge cases', () => {
  it('returns the contracts defaults with no settings', () => {
    const expected = { DHASH_IDENTICAL: 4, DHASH_REUSED: 8, DHASH_RECURRENCE_CANDIDATE: 18, GPS_MAX_METERS: 75 };
    expect(forensicThresholds(null)).toEqual(expected);
    expect(forensicThresholds({})).toEqual(expected);
    expect(forensicThresholds({ thresholds: null })).toEqual(expected);
  });

  it('keeps a setting of 0 instead of the default', () => {
    expect(forensicThresholds({ thresholds: { dhashIdentical: 0, gpsMaxMeters: 0 } })).toMatchObject({ DHASH_IDENTICAL: 0, GPS_MAX_METERS: 0 });
  });

  it('maps every admin field to its contracts key', () => {
    expect(forensicThresholds({ thresholds: { dhashIdentical: 1, dhashReused: 2, dhashRecurrence: 3, gpsMaxMeters: 4 } })).toEqual({
      DHASH_IDENTICAL: 1,
      DHASH_REUSED: 2,
      DHASH_RECURRENCE_CANDIDATE: 3,
      GPS_MAX_METERS: 4,
    });
  });

  it('uses the default for a null field', () => {
    expect(forensicThresholds({ thresholds: { dhashRecurrence: null } }).DHASH_RECURRENCE_CANDIDATE).toBe(18);
  });

  it('ignores unrelated threshold fields', () => {
    expect(Object.keys(forensicThresholds({ thresholds: { passMinConfidence: 90 } }))).toEqual(['DHASH_IDENTICAL', 'DHASH_REUSED', 'DHASH_RECURRENCE_CANDIDATE', 'GPS_MAX_METERS']);
  });
});
