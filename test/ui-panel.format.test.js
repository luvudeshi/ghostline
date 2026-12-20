import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { formatWhen, photoCaption, sentenceCase } from '../static/panel/src/components/format.js';

// formatWhen prints in the viewer's time zone; pin one so the expected hour and day are the same everywhere.
const realTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
});
afterAll(() => {
  if (realTz === undefined) delete process.env.TZ;
  else process.env.TZ = realTz;
});

describe('ui-panel formatWhen', () => {
  it('prints day, short month, hour and minute, and leaves the year and seconds out', () => {
    const out = formatWhen('2026-12-03T09:14:27Z');
    expect(typeof out).toBe('string');
    expect(out).toMatch(/\b3\b/);
    // hour: 'numeric', so en-US drops the leading zero ('Dec 3, 9:14 AM'); en-GB keeps 24-hour '09:14'.
    expect(out).toMatch(/\b0?9[:.]14\b/);
    expect(out).not.toMatch(/2026/);
    expect(out).not.toMatch(/27/);
  });

  it('returns null when there is no usable date, so captions can drop it', () => {
    for (const bad of [null, undefined, '', 'not a date', NaN]) expect(formatWhen(bad)).toBeNull();
  });
});

describe('ui-panel photoCaption', () => {
  it('joins the role, the time and an extra part with commas, never middle dots', () => {
    const when = formatWhen('2026-12-03T09:14:00Z');
    const out = photoCaption('Before', '2026-12-03T09:14:00Z', 'Dana Ortiz');
    expect(out).toBe(`Before, ${when}, Dana Ortiz`);
    expect(out).not.toMatch(/[·•]/);
  });

  it('drops the parts it does not have', () => {
    expect(photoCaption('After', null)).toBe('After');
    expect(photoCaption('After', 'not a date', 'Sam')).toBe('After, Sam');
    expect(photoCaption('After', '2026-12-03T09:14:00Z')).toBe(`After, ${formatWhen('2026-12-03T09:14:00Z')}`);
    expect(photoCaption(null, null)).toBe('');
  });
});

describe('ui-panel sentenceCase', () => {
  it('capitalises the first letter and leaves the rest as the model wrote it', () => {
    expect(sentenceCase('leaking joint on the chilled water pipe')).toBe('Leaking joint on the chilled water pipe');
    expect(sentenceCase('crack below asset tag WAL-3-302')).toBe('Crack below asset tag WAL-3-302');
    expect(sentenceCase('Already fine')).toBe('Already fine');
  });

  it('trims, and gives an empty string for nothing', () => {
    expect(sentenceCase('  oil leak under pump 3 ')).toBe('Oil leak under pump 3');
    expect(sentenceCase('')).toBe('');
    expect(sentenceCase(null)).toBe('');
    expect(sentenceCase(undefined)).toBe('');
  });
});
