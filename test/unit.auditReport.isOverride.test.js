import { describe, it, expect } from 'vitest';
import { isOverride } from '../static/audit/src/lib/report.js';
import { STATUS } from '../src/contracts.js';

describe('isOverride (static/audit/src/lib/report.js)', () => {
  it('is true for both reviewer override statuses', () => {
    expect(isOverride(STATUS.OVERRIDDEN_PASS)).toBe(true);
    expect(isOverride(STATUS.OVERRIDDEN_FAIL)).toBe(true);
    expect(isOverride('override_pass')).toBe(true);
    expect(isOverride('override_fail')).toBe(true);
  });

  it('is false for model verdicts', () => {
    expect(isOverride(STATUS.PASS)).toBe(false);
    expect(isOverride(STATUS.FAIL)).toBe(false);
    expect(isOverride(STATUS.UNCERTAIN)).toBe(false);
  });

  it('is false for missing values and near misses', () => {
    expect(isOverride(undefined)).toBe(false);
    expect(isOverride(null)).toBe(false);
    expect(isOverride('')).toBe(false);
    expect(isOverride('OVERRIDE_PASS')).toBe(false);
    expect(isOverride('override')).toBe(false);
  });
});
