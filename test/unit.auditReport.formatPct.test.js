import { describe, it, expect } from 'vitest';
import { formatPct } from '../static/audit/src/lib/report.js';

describe('formatPct (static/audit/src/lib/report.js)', () => {
  it('rounds to a whole percent by default', () => {
    expect(formatPct(23.4)).toBe('23%');
    expect(formatPct(23.5)).toBe('24%');
    expect(formatPct(0)).toBe('0%');
    expect(formatPct(100)).toBe('100%');
  });

  it('keeps the asked number of digits', () => {
    expect(formatPct(23.456, 1)).toBe('23.5%');
    expect(formatPct(5, 2)).toBe('5.00%');
  });

  it('shows a dash for null and undefined', () => {
    expect(formatPct(null)).toBe('–');
    expect(formatPct(undefined)).toBe('–');
  });

  it('shows a dash for NaN and infinities', () => {
    expect(formatPct(NaN)).toBe('–');
    expect(formatPct(Infinity)).toBe('–');
    expect(formatPct(-Infinity)).toBe('–');
  });

  it('shows a dash for numeric strings, which are not finite numbers', () => {
    expect(formatPct('23')).toBe('–');
  });

  it('keeps the sign of a negative value', () => {
    expect(formatPct(-3.2)).toBe('-3%');
  });
});
