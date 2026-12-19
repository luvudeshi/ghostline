import { describe, it, expect } from 'vitest';
import { gpsDistance } from '../src/privacy/minimize.js';

describe('gpsDistance', () => {
  it('is 0 for the same point', () => {
    expect(gpsDistance({ lat: 30.28, lon: -97.73 }, { lat: 30.28, lon: -97.73 })).toBe(0);
  });

  it('is about 111 km for one degree of latitude', () => {
    const d = gpsDistance({ lat: 0, lon: 0 }, { lat: 1, lon: 0 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('is the same in both directions', () => {
    const a = { lat: 51.5, lon: -0.12 };
    const b = { lat: 48.85, lon: 2.35 };
    expect(gpsDistance(a, b)).toBe(gpsDistance(b, a));
  });

  it('returns whole metres', () => {
    expect(Number.isInteger(gpsDistance({ lat: 30.2849, lon: -97.7341 }, { lat: 30.2851, lon: -97.7343 }))).toBe(true);
  });

  it('accepts numeric strings', () => {
    expect(gpsDistance({ lat: '0', lon: '0' }, { lat: 0, lon: '1' })).toBe(gpsDistance({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }));
  });

  it('returns null when either point is missing', () => {
    expect(gpsDistance(null, { lat: 0, lon: 0 })).toBeNull();
    expect(gpsDistance({ lat: 0, lon: 0 }, undefined)).toBeNull();
  });

  it('returns null for a missing, empty or non-numeric coordinate', () => {
    expect(gpsDistance({ lat: 0 }, { lat: 0, lon: 0 })).toBeNull();
    expect(gpsDistance({ lat: '', lon: 0 }, { lat: 0, lon: 0 })).toBeNull();
    expect(gpsDistance({ lat: null, lon: 0 }, { lat: 0, lon: 0 })).toBeNull();
    expect(gpsDistance({ lat: 'north', lon: 0 }, { lat: 0, lon: 0 })).toBeNull();
  });

  it('handles antipodal points without NaN', () => {
    const d = gpsDistance({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
    expect(d).toBeGreaterThan(20_000_000);
    expect(d).toBeLessThan(20_100_000);
  });
});
