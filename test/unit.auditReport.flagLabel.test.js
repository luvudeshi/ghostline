import { describe, it, expect } from 'vitest';
import { flagLabel, flagExplain, FLAG_COPY } from '../static/audit/src/lib/report.js';

describe('flagLabel (static/audit/src/lib/report.js)', () => {
  it('uses the copy for a known flag code', () => {
    expect(flagLabel('after_reused_from_other_issue')).toBe('Reused photo');
    expect(flagLabel('gps_mismatch')).toBe(FLAG_COPY.gps_mismatch.label);
  });

  it('turns underscores into spaces for an unknown code', () => {
    expect(flagLabel('some_new_flag')).toBe('some new flag');
  });

  it('turns odd inputs into a string', () => {
    expect(flagLabel(undefined)).toBe('undefined');
    expect(flagLabel(12)).toBe('12');
  });
});

describe('flagExplain (static/audit/src/lib/report.js)', () => {
  it('returns the stock explanation when there is no detail', () => {
    expect(flagExplain({ code: 'after_identical_to_before', detail: '' })).toBe(FLAG_COPY.after_identical_to_before.explain);
  });

  it('adds the detail after the stock explanation with one space', () => {
    expect(flagExplain({ code: 'no_exif', detail: 'Stripped by the upload app.' })).toBe(`${FLAG_COPY.no_exif.explain} Stripped by the upload app.`);
  });

  it('returns only the detail for an unknown code', () => {
    expect(flagExplain({ code: 'mystery', detail: '  Looked odd.  ' })).toBe('Looked odd.');
  });

  it('returns an empty string for an unknown code with no detail', () => {
    expect(flagExplain({ code: 'mystery' })).toBe('');
  });
});
