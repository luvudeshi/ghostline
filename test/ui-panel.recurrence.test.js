import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cameBackText, canShowStrip, closestFirst, daysBetween, earlierRule } from '../static/panel/src/lib/recurrence.js';
import { formatDay } from '../static/panel/src/components/format.js';

describe('ui-panel recurrence closestFirst', () => {
  it('puts the closest photo match first', () => {
    const out = closestFirst([
      { issueKey: 'FAC-3', distance: 14 },
      { issueKey: 'FAC-7', distance: 6 },
      { issueKey: 'FAC-9', distance: 9 },
    ]);
    expect(out.map((r) => r.issueKey)).toEqual(['FAC-7', 'FAC-9', 'FAC-3']);
  });

  it('keeps the stored order for equal distances and puts unmeasured entries last', () => {
    const out = closestFirst([
      { issueKey: 'FAC-1' },
      { issueKey: 'FAC-2', distance: 5 },
      { issueKey: 'FAC-3', distance: 5 },
      { issueKey: 'FAC-4', distance: null },
    ]);
    expect(out.map((r) => r.issueKey)).toEqual(['FAC-2', 'FAC-3', 'FAC-1', 'FAC-4']);
    expect(out[2].distance).toBeNull();
  });

  it('treats a distance of 0 as the closest match, not as missing', () => {
    const out = closestFirst([
      { issueKey: 'FAC-5', distance: 3 },
      { issueKey: 'FAC-6', distance: 0 },
    ]);
    expect(out[0]).toEqual({ issueKey: 'FAC-6', distance: 0 });
  });

  it('reads bare keys from older states and drops repeats and empty entries', () => {
    const out = closestFirst(['FAC-3', { issueKey: 'FAC-3', distance: 2 }, null, { issueKey: '  ' }, {}, 'FAC-8']);
    expect(out).toEqual([
      { issueKey: 'FAC-3', distance: null },
      { issueKey: 'FAC-8', distance: null },
    ]);
  });

  it('gives an empty list for anything that is not a list', () => {
    for (const bad of [null, undefined, '', 'FAC-3', 7, {}]) expect(closestFirst(bad)).toEqual([]);
  });
});

describe('ui-panel recurrence daysBetween and cameBackText', () => {
  it('counts whole days from the earlier fix to this report', () => {
    expect(daysBetween('2026-12-11T10:00:00Z', '2026-12-17T09:00:00Z')).toBe(5);
    expect(daysBetween('2026-12-11T10:00:00Z', '2026-12-17T10:00:00Z')).toBe(6);
    expect(cameBackText('2026-12-11T10:00:00Z', '2026-12-17T10:00:00Z')).toBe('came back 6 days after the earlier work item was closed');
  });

  it('says "the same day" under 24 hours and "1 day" without the plural', () => {
    expect(cameBackText('2026-12-11T10:00:00Z', '2026-12-12T09:59:00Z')).toBe('came back the same day');
    expect(cameBackText('2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z')).toBe('came back the same day');
    expect(cameBackText('2026-12-11T10:00:00Z', '2026-12-12T10:00:00Z')).toBe('came back 1 day after the earlier work item was closed');
  });

  it('makes no claim about time when a date is missing, unusable or out of order', () => {
    expect(daysBetween(null, '2026-12-17T10:00:00Z')).toBeNull();
    expect(daysBetween('2026-12-11T10:00:00Z', undefined)).toBeNull();
    expect(daysBetween('not a date', '2026-12-17T10:00:00Z')).toBeNull();
    // The earlier item was closed after this one was reported: no "after N days".
    expect(daysBetween('2026-12-18T10:00:00Z', '2026-12-17T10:00:00Z')).toBeNull();
    expect(cameBackText(null, null)).toBe('came back');
    expect(cameBackText('2026-12-18T10:00:00Z', '2026-12-17T10:00:00Z')).toBe('came back');
  });
});

describe('ui-panel recurrence earlierRule', () => {
  it('maps how the earlier fix was left onto a print rule', () => {
    expect(earlierRule('pass')).toBe('pass');
    expect(earlierRule('override_pass')).toBe('pass');
    expect(earlierRule('fail')).toBe('fail');
    expect(earlierRule('override_fail')).toBe('fail');
    expect(earlierRule('uncertain')).toBe('uncertain');
  });

  it('gives no rule when the earlier item was never checked', () => {
    for (const s of [null, undefined, '', 'verifying', 'baselined', 'needs_baseline']) expect(earlierRule(s)).toBeNull();
  });
});

describe('ui-panel recurrence canShowStrip', () => {
  const ok = { issueKey: 'FAC-7', afterThumb: { dataUrl: 'data:image/jpeg;base64,AAAA', width: 400, height: 300 } };

  it('is true only for a visible earlier item with its after photo', () => {
    expect(canShowStrip(ok)).toBe(true);
  });

  it('keeps the text note when the item is hidden, failed, has no photo, or is still loading', () => {
    expect(canShowStrip(null)).toBe(false);
    expect(canShowStrip(undefined)).toBe(false);
    expect(canShowStrip({ hidden: true })).toBe(false);
    expect(canShowStrip({ ...ok, hidden: true })).toBe(false);
    expect(canShowStrip({ error: "FAC-7 isn't recorded as an earlier fix of this work item." })).toBe(false);
    expect(canShowStrip({ ...ok, afterThumb: null })).toBe(false);
    expect(canShowStrip({ ...ok, afterThumb: { dataUrl: '' } })).toBe(false);
    expect(canShowStrip({ afterThumb: ok.afterThumb })).toBe(false);
  });
});

describe('ui-panel formatDay', () => {
  // formatDay prints in the viewer's time zone; pin one so the day is the same everywhere.
  const realTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'UTC';
  });
  afterAll(() => {
    if (realTz === undefined) delete process.env.TZ;
    else process.env.TZ = realTz;
  });

  it('prints the day and a short month, with no year and no time', () => {
    const out = formatDay('2026-12-11T10:14:27Z', new Date('2026-12-20T12:00:00Z'));
    expect(typeof out).toBe('string');
    expect(out).toMatch(/\b11\b/);
    expect(out).toMatch(/Dec/i);
    expect(out).not.toMatch(/2026/);
    expect(out).not.toMatch(/10[:.]14/);
  });

  it('adds the year only when it is not the current one', () => {
    const out = formatDay('2025-12-11T10:14:27Z', new Date('2026-12-20T12:00:00Z'));
    expect(out).toMatch(/\b11\b/);
    expect(out).toMatch(/2025/);
  });

  it('returns null when there is no usable date, so captions can drop it', () => {
    for (const bad of [null, undefined, '', 'not a date', NaN]) expect(formatDay(bad)).toBeNull();
  });
});
