import { describe, it, expect } from 'vitest';
import { countVerdicts } from '../static/audit/src/lib/report.js';

describe('countVerdicts (static/audit/src/lib/report.js)', () => {
  it('starts every known verdict at zero for an empty list', () => {
    expect(countVerdicts([])).toEqual({ pass: 0, fail: 0, uncertain: 0, skipped: 0 });
  });

  it('counts each verdict', () => {
    const items = [{ verdict: 'pass' }, { verdict: 'fail' }, { verdict: 'pass' }, { verdict: 'uncertain' }, { verdict: 'skipped' }, { verdict: 'pass' }];
    expect(countVerdicts(items)).toEqual({ pass: 3, fail: 1, uncertain: 1, skipped: 1 });
  });

  it('adds a key for a verdict it does not know', () => {
    expect(countVerdicts([{ verdict: 'override_pass' }, { verdict: 'override_pass' }])).toEqual({
      pass: 0,
      fail: 0,
      uncertain: 0,
      skipped: 0,
      override_pass: 2,
    });
  });

  it('does not change the items it reads', () => {
    const items = [{ verdict: 'fail' }];
    countVerdicts(items);
    expect(items).toEqual([{ verdict: 'fail' }]);
  });
});
