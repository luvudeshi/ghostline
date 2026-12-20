import { describe, it, expect } from 'vitest';
import { dateTimeWords, dateWords } from '../static/audit/src/lib/dates.js';
import { relativeTime } from '../static/audit/src/lib/report.js';
import { isTransient } from '../static/audit/src/lib/samplePlan.js';

describe('audit dates follow the shared shape (consistency spec 2 and 3)', () => {
  it('date and time: the locale shape with a short month and a numeric hour', () => {
    const d = new Date(2026, 11, 20, 3, 52);
    expect(dateTimeWords(d)).toBe(d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    expect(dateTimeWords(d.toISOString())).toBe(dateTimeWords(d));
    expect(dateTimeWords('nope')).toBeNull();
    expect(dateTimeWords(null)).toBeNull();
  });

  it('date only: the year appears only when it is not the current one', () => {
    const now = new Date(2026, 11, 20);
    expect(dateWords(new Date(2026, 2, 3), now)).toBe(new Date(2026, 2, 3).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    expect(dateWords(new Date(2025, 2, 3), now)).toMatch(/2025/);
    expect(dateWords(new Date(2026, 2, 3), now)).not.toMatch(/2026/);
    expect(dateWords('', now)).toBeNull();
  });

  it('relative times spell the unit out, and fall back to the date past 30 days', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    expect(relativeTime('2026-12-17T11:59:00Z', now)).toBe('1 minute ago');
    expect(relativeTime('2026-12-17T11:55:00Z', now)).toBe('5 minutes ago');
    expect(relativeTime('2026-12-17T11:00:00Z', now)).toBe('1 hour ago');
    expect(relativeTime('2026-12-14T12:00:00Z', now)).toBe('3 days ago');
    expect(relativeTime('2026-10-01T12:00:00Z', now)).toBe(dateWords('2026-10-01T12:00:00Z', new Date(now)));
    expect(relativeTime('2026-12-17T10:00:00Z', now)).not.toMatch(/\b(h|min|d) ago/);
  });

  it("the contracted network error is still retried", () => {
    expect(isTransient(new Error("Couldn't reach Ghostline. Try again in a moment."))).toBe(true);
    expect(isTransient(new Error('Could not reach Ghostline (sampleAttach).'))).toBe(true);
  });
});
