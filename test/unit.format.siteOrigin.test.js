import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

const { siteOrigin } = await import('../src/rovo/format.js');

describe('siteOrigin', () => {
  it('keeps only the protocol and host of an https site URL', () => {
    expect(siteOrigin('https://acme.atlassian.net/jira/software/projects/FAC/boards/1')).toBe('https://acme.atlassian.net');
  });

  it('keeps an explicit port', () => {
    expect(siteOrigin('https://jira.example.com:8443/browse/FAC-1')).toBe('https://jira.example.com:8443');
  });

  it('accepts an upper-case scheme and lower-cases the result', () => {
    expect(siteOrigin('HTTPS://Acme.Atlassian.net/x')).toBe('https://acme.atlassian.net');
  });

  it('returns null for plain http and other schemes', () => {
    expect(siteOrigin('http://acme.atlassian.net/x')).toBeNull();
    expect(siteOrigin('ftp://acme.atlassian.net/x')).toBeNull();
    expect(siteOrigin('//acme.atlassian.net/x')).toBeNull();
  });

  it('returns null for the API gateway and its subdomains', () => {
    expect(siteOrigin('https://api.atlassian.com/ex/jira/abc/rest/api/3/issue/1')).toBeNull();
    expect(siteOrigin('https://API.Atlassian.com/')).toBeNull();
    expect(siteOrigin('https://eu.api.atlassian.com/x')).toBeNull();
  });

  it('does not treat a lookalike host as the gateway', () => {
    expect(siteOrigin('https://myapi.atlassian.com/x')).toBe('https://myapi.atlassian.com');
  });

  it('returns null for non-strings, empty text and unparsable URLs', () => {
    expect(siteOrigin(undefined)).toBeNull();
    expect(siteOrigin(null)).toBeNull();
    expect(siteOrigin(42)).toBeNull();
    expect(siteOrigin('')).toBeNull();
    expect(siteOrigin('https://')).toBeNull();
  });
});
