import { describe, it, expect } from 'vitest';
import { itemVerdict } from '../src/store/sql.js';

describe('itemVerdict', () => {
  it('maps a reviewer pass to pass with override', () => {
    expect(itemVerdict('override_pass')).toEqual({ verdict: 'pass', override: true });
  });

  it('maps a reviewer fail to fail with override', () => {
    expect(itemVerdict('override_fail')).toEqual({ verdict: 'fail', override: true });
  });

  it('keeps model verdicts as they are', () => {
    expect(itemVerdict('pass')).toEqual({ verdict: 'pass', override: false });
    expect(itemVerdict('fail')).toEqual({ verdict: 'fail', override: false });
    expect(itemVerdict('uncertain')).toEqual({ verdict: 'uncertain', override: false });
  });

  it('returns a null verdict for empty values', () => {
    expect(itemVerdict(null)).toEqual({ verdict: null, override: false });
    expect(itemVerdict(undefined)).toEqual({ verdict: null, override: false });
    expect(itemVerdict('')).toEqual({ verdict: null, override: false });
  });

  it('does not treat a different case as an override', () => {
    expect(itemVerdict('OVERRIDE_PASS')).toEqual({ verdict: 'OVERRIDE_PASS', override: false });
  });
});
