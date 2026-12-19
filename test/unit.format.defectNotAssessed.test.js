import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const { defectNotAssessed } = await import('../src/rovo/format.js');

describe('defectNotAssessed', () => {
  it('is false for empty input', () => {
    expect(defectNotAssessed(undefined)).toBe(false);
    expect(defectNotAssessed(null)).toBe(false);
    expect(defectNotAssessed({})).toBe(false);
  });

  it('is false unless same place is exactly no', () => {
    const analysis = { observation: 'Not assessed: other place' };
    expect(defectNotAssessed({ samePlace: 'yes', analysis })).toBe(false);
    expect(defectNotAssessed({ samePlace: 'uncertain', analysis })).toBe(false);
    expect(defectNotAssessed({ samePlace: 'yes', defectAssessed: false })).toBe(false);
  });

  it('uses defectAssessed from a compact state when it is a boolean', () => {
    expect(defectNotAssessed({ samePlace: 'no', defectAssessed: false })).toBe(true);
    expect(defectNotAssessed({ samePlace: 'no', defectAssessed: true })).toBe(false);
  });

  it('lets a boolean defectAssessed win over the analysis text', () => {
    expect(defectNotAssessed({ samePlace: 'no', defectAssessed: true, analysis: { observation: 'Not assessed: other place' } })).toBe(false);
  });

  it('reads a Not assessed observation or claim reason from a stored verdict', () => {
    expect(defectNotAssessed({ samePlace: 'no', analysis: { observation: 'Not assessed: the after photo shows a different wall' } })).toBe(true);
    expect(defectNotAssessed({ samePlace: 'no', analysis: { claimReason: 'not ASSESSED because of the place' } })).toBe(true);
  });

  it('needs the phrase at the start and as a whole word', () => {
    expect(defectNotAssessed({ samePlace: 'no', analysis: { observation: 'The crack was Not assessed' } })).toBe(false);
    expect(defectNotAssessed({ samePlace: 'no', analysis: { observation: 'Not assessedx' } })).toBe(false);
  });

  it('is false with same place no but no marker at all', () => {
    expect(defectNotAssessed({ samePlace: 'no' })).toBe(false);
    expect(defectNotAssessed({ samePlace: 'no', analysis: { observation: 'Crack still visible' } })).toBe(false);
  });
});
