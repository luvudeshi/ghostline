import { describe, it, expect } from 'vitest';
import { flagLabel } from '../src/confluence/report.js';
import { FLAGS } from '../src/contracts.js';

describe('flagLabel', () => {
  it('gives the short label for known flag codes', () => {
    expect(flagLabel('after_reused_from_other_issue')).toBe('Reused photo');
    expect(flagLabel('gps_mismatch')).toBe('GPS far from the before photo');
    expect(flagLabel('low_alignment')).toBe('Different angle');
    expect(flagLabel('no_exif')).toBe('No capture time');
  });
  it('has a label for every flag in the contracts', () => {
    for (const { code } of Object.values(FLAGS)) {
      const label = flagLabel(code);
      expect(label).not.toBe(code.replace(/_/g, ' '));
      expect(label.length).toBeGreaterThan(0);
    }
  });
  it('turns underscores into spaces for an unknown code', () => {
    expect(flagLabel('brand_new_flag')).toBe('brand new flag');
    expect(flagLabel('plain')).toBe('plain');
  });
  it('is an empty string for a missing code', () => {
    expect(flagLabel(undefined)).toBe('');
    expect(flagLabel(null)).toBe('');
  });
  it('stringifies a non-string code', () => {
    expect(flagLabel(42)).toBe('42');
  });
});
