import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

import { statusWord } from '../src/rovo/format.js';

describe('statusWord', () => {
  it('maps settled verdicts to glossary words', () => {
    expect(statusWord('pass')).toBe('Verified');
    expect(statusWord('fail')).toBe('Not fixed');
    expect(statusWord('uncertain')).toBe('Needs review');
  });

  it('maps reviewer overrides', () => {
    expect(statusWord('override_pass')).toBe('Approved by a reviewer');
    expect(statusWord('override_fail')).toBe('Rejected by a reviewer');
  });

  it('maps in-progress states', () => {
    expect(statusWord('verifying')).toBe('Verifying fix');
    expect(statusWord('baselined')).toBe('Ready for after photo');
    expect(statusWord('none')).toBe('Not checked yet (no before photo read)');
  });

  it('falls back to the raw value for an unknown status', () => {
    expect(statusWord('weird')).toBe('weird');
    expect(statusWord(42)).toBe('42');
  });

  it('turns null and undefined into the none fallback string', () => {
    expect(statusWord(null)).toBe('none');
    expect(statusWord(undefined)).toBe('none');
  });

  it('is case sensitive', () => {
    expect(statusWord('PASS')).toBe('PASS');
  });
});
