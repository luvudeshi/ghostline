import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const { reviewEase } = await import('../src/rovo/format.js');

describe('reviewEase', () => {
  it('ranks one flag as quickest (0)', () => {
    expect(reviewEase({ flags: [{ code: 'similar_photo' }] })).toBe(0);
  });

  it('ranks a claim that does not match as quickest (0)', () => {
    expect(reviewEase({ flags: [], claimSupported: 'no' })).toBe(0);
    expect(reviewEase({ flags: ['a', 'b'], claimSupported: 'no' })).toBe(0);
  });

  it('ranks no flags or several flags as middle (1)', () => {
    expect(reviewEase({})).toBe(1);
    expect(reviewEase({ flags: [] })).toBe(1);
    expect(reviewEase({ flags: ['a', 'b'] })).toBe(1);
    expect(reviewEase({ flags: [], claimSupported: 'uncertain' })).toBe(1);
  });

  it('ranks a different place as slowest (2), even with one flag', () => {
    expect(reviewEase({ samePlace: 'no' })).toBe(2);
    expect(reviewEase({ samePlace: 'no', flags: ['a'], claimSupported: 'no' })).toBe(2);
  });

  it('ranks an unclear fix as slowest (2)', () => {
    expect(reviewEase({ defectResolved: 'uncertain', flags: ['a'] })).toBe(2);
  });

  it('does not treat other same place answers as slowest', () => {
    expect(reviewEase({ samePlace: 'uncertain', flags: ['a'] })).toBe(0);
    expect(reviewEase({ defectResolved: 'no' })).toBe(1);
  });

  it('sorts a queue quickest first', () => {
    const items = [
      { issueKey: 'A', samePlace: 'no' },
      { issueKey: 'B', flags: ['x', 'y'] },
      { issueKey: 'C', flags: ['x'] },
    ];
    expect([...items].sort((a, b) => reviewEase(a) - reviewEase(b)).map((i) => i.issueKey)).toEqual(['C', 'B', 'A']);
  });
});
