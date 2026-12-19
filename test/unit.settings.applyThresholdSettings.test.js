import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { applyThresholdSettings } = await import('../src/settings.js');

describe('applyThresholdSettings edge cases', () => {
  it('uses the contracts minimum of 70 with no settings', () => {
    expect(applyThresholdSettings({ threshold: 80, total: 1 }, null)).toEqual({ threshold: 70, total: 1, calibrated: false });
  });

  it('handles a null calibration', () => {
    expect(applyThresholdSettings(null, { thresholds: { passMinConfidence: 85 } })).toEqual({ threshold: 85, total: 0, calibrated: false });
  });

  it('needs at least 3 decisions to calibrate', () => {
    const s = { thresholds: { passMinConfidence: 70 } };
    expect(applyThresholdSettings({ threshold: 80, total: 2 }, s).calibrated).toBe(false);
    expect(applyThresholdSettings({ threshold: 80, total: 3 }, s)).toEqual({ threshold: 80, total: 3, calibrated: true });
  });

  it('stays uncalibrated when the threshold is not a number', () => {
    expect(applyThresholdSettings({ threshold: 'x', total: 10 }, null)).toEqual({ threshold: 70, total: 10, calibrated: false });
  });

  it('clamps a shifted threshold to 50 at the bottom', () => {
    expect(applyThresholdSettings({ threshold: 55, total: 5 }, { thresholds: { passMinConfidence: 50 } }).threshold).toBe(50);
  });

  it('rounds a fractional result', () => {
    expect(applyThresholdSettings({ threshold: 72.4, total: 5 }, null).threshold).toBe(72);
  });

  it('falls back to 70 when the admin minimum is not a number', () => {
    expect(applyThresholdSettings({ threshold: 75, total: 5 }, { thresholds: { passMinConfidence: 'high' } }).threshold).toBe(75);
  });

  it('keeps other calibration fields', () => {
    expect(applyThresholdSettings({ threshold: 75, total: 5, approvals: 4 }, null)).toMatchObject({ approvals: 4 });
  });
});
