import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const { siteFromSelf } = await import('../src/rovo/format.js');

describe('siteFromSelf', () => {
  it('reads the site base from an issue self link', () => {
    expect(siteFromSelf('https://acme.atlassian.net/rest/api/3/issue/10001')).toBe('https://acme.atlassian.net');
  });

  it('works for the version 2 REST path too', () => {
    expect(siteFromSelf('https://acme.atlassian.net/rest/api/2/issue/10001')).toBe('https://acme.atlassian.net');
  });

  it('returns null for a gateway self link', () => {
    expect(siteFromSelf('https://api.atlassian.com/rest/api/3/issue/10001')).toBeNull();
  });

  it('returns null when the link is not a REST API link', () => {
    expect(siteFromSelf('https://acme.atlassian.net/browse/FAC-1')).toBeNull();
    expect(siteFromSelf('https://acme.atlassian.net/ex/jira/abc/rest/api/3/issue/1')).toBeNull();
  });

  it('returns null for an http link', () => {
    expect(siteFromSelf('http://acme.atlassian.net/rest/api/3/issue/1')).toBeNull();
  });

  it('returns null for non-strings and empty text', () => {
    expect(siteFromSelf(undefined)).toBeNull();
    expect(siteFromSelf(null)).toBeNull();
    expect(siteFromSelf({ self: 'https://acme.atlassian.net/rest/api/3/issue/1' })).toBeNull();
    expect(siteFromSelf('')).toBeNull();
  });
});
