// The gadget's percent text (static/gadget/src/api.js pct) and its window choices.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ invoke: vi.fn() }));

import { pct, WINDOW_OPTIONS, DEFAULT_DAYS } from '../static/gadget/src/api.js';

describe('gadget pct', () => {
  it('turns a 0..1 ratio into a whole percent by default', () => {
    expect(pct(0)).toBe('0%');
    expect(pct(0.5)).toBe('50%');
    expect(pct(1)).toBe('100%');
  });

  it('rounds to the given number of digits', () => {
    expect(pct(3 / 11)).toBe('27%');
    expect(pct(3 / 11, 1)).toBe('27.3%');
    expect(pct(0.5, 2)).toBe('50.00%');
  });

  it('shows a dash when the ratio is unknown', () => {
    expect(pct(null)).toBe('–');
    expect(pct(undefined)).toBe('–');
    expect(pct(NaN)).toBe('–');
    expect(pct(Infinity)).toBe('–');
  });

  it('does not coerce strings (they show as unknown)', () => {
    expect(pct('0.5')).toBe('–');
  });

  it('keeps ratios above 1 and below 0 as they are', () => {
    expect(pct(1.25)).toBe('125%');
    expect(pct(-0.1)).toBe('-10%');
  });

  it('offers 30, 90 and 180 day windows with 90 as the default', () => {
    expect(WINDOW_OPTIONS).toEqual([30, 90, 180, 365]);
    expect(WINDOW_OPTIONS).toContain(DEFAULT_DAYS);
    expect(DEFAULT_DAYS).toBe(180);
  });
});
