import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

import { browseUrl } from '../src/rovo/format.js';

describe('browseUrl', () => {
  it('builds a browse link from a base and key', () => {
    expect(browseUrl('https://acme.atlassian.net', 'FAC-12')).toBe('https://acme.atlassian.net/browse/FAC-12');
  });

  it('encodes characters that are not safe in a path', () => {
    expect(browseUrl('https://x', 'A B/1')).toBe('https://x/browse/A%20B%2F1');
  });

  it('returns null without a base', () => {
    expect(browseUrl('', 'FAC-1')).toBeNull();
    expect(browseUrl(null, 'FAC-1')).toBeNull();
    expect(browseUrl(undefined, 'FAC-1')).toBeNull();
  });

  it('returns null without an issue key', () => {
    expect(browseUrl('https://x', '')).toBeNull();
    expect(browseUrl('https://x', null)).toBeNull();
  });

  it('does not strip a trailing slash on the base', () => {
    expect(browseUrl('https://x/', 'FAC-1')).toBe('https://x//browse/FAC-1');
  });
});
