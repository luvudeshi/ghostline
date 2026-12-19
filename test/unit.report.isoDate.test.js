import { describe, it, expect } from 'vitest';
import { isoDate } from '../src/confluence/report.js';

// 2026-12-20 03:30 UTC is still 2026-12-19 in New York and already 2026-12-20 in Tokyo.
const LATE = '2026-12-20T03:30:00.000Z';

describe('isoDate', () => {
  it('uses the UTC day when no zone is given', () => {
    expect(isoDate(LATE)).toBe('2026-12-20');
    expect(isoDate(LATE, 'UTC')).toBe('2026-12-20');
  });
  it('uses the day in the given zone', () => {
    expect(isoDate(LATE, 'America/New_York')).toBe('2026-12-19');
    expect(isoDate(LATE, 'Asia/Tokyo')).toBe('2026-12-20');
  });
  it('falls back to the UTC day for an invalid zone', () => {
    expect(isoDate(LATE, 'Mars/Olympus_Mons')).toBe('2026-12-20');
  });
  it('accepts a Date object and an epoch number', () => {
    expect(isoDate(new Date(LATE))).toBe('2026-12-20');
    expect(isoDate(Date.parse(LATE), 'America/New_York')).toBe('2026-12-19');
  });
  it('zero pads the month and day', () => {
    expect(isoDate('2026-01-05T12:00:00Z', 'Europe/London')).toBe('2026-01-05');
  });
  it('falls back to today for an unreadable value', () => {
    const before = new Date().toISOString().slice(0, 10);
    const got = isoDate('not a date');
    const after = new Date().toISOString().slice(0, 10);
    expect([before, after]).toContain(got);
  });
});
