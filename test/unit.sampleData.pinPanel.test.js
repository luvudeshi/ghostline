// #479: "Load sample data" puts the Ghostline proof of fix panel on each sample work item when it creates it
// (pinSamplePanel in src/resolvers/sampleData.js). Jira shows an issue panel only after someone picks it from
// the work item's app buttons and records that as an issue property keyed by the panel's extension key; on a
// fresh site a person who doesn't find the button sees no panel, and only the panel starts the before-photo read.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const m = vi.hoisted(() => ({
  app: vi.fn(),
  user: vi.fn(),
  ctx: vi.fn(() => ({ appAri: { appId: 'app-1' }, environmentAri: { environmentId: 'env-1' } })),
}));

// The real route(): it refuses "/" in a path parameter and encodes nothing, which is why the key goes in encoded.
vi.mock('@forge/api', async () => {
  const { route } = await vi.importActual('@forge/api');
  const api = { asUser: () => ({ requestJira: m.user }), asApp: () => ({ requestJira: m.app }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp, getAppContext: m.ctx };
});
vi.mock('@forge/kvs', () => {
  const kvs = { get: async () => undefined, set: async () => {}, delete: async () => {} };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (prefix) => ({ prefix }) } };
});

const { pinSamplePanel, PANEL_MODULE_KEY } = await import('../src/resolvers/sampleData.js');

const PANEL_KEY = 'ari:cloud:ecosystem::extension/app-1/env-1/static/ghostline-panel';
const ok = (status = 201) => ({ ok: status < 300, status, text: async () => '' });

beforeEach(() => {
  m.app.mockReset();
  m.user.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('pinSamplePanel', () => {
  it('names the issue panel module of manifest.yml', () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    expect(manifest).toMatch(new RegExp(`jira:issuePanel:\\s*\\n\\s*- key: ${PANEL_MODULE_KEY}\\n`));
    expect(PANEL_MODULE_KEY).toBe('ghostline-panel');
  });

  it('writes the property Jira itself writes when a person adds the panel, as the user', async () => {
    m.user.mockResolvedValue(ok(201));
    expect(await pinSamplePanel('GHST-17', { now: 1797827755070 })).toBe(true);
    expect(m.user).toHaveBeenCalledTimes(1);
    expect(m.app).not.toHaveBeenCalled();
    const [path, init] = m.user.mock.calls[0];
    expect(path.value).toBe(`/rest/api/3/issue/GHST-17/properties/${encodeURIComponent(PANEL_KEY)}`);
    expect(init.method).toBe('PUT');
    const value = JSON.parse(init.body);
    expect(value).toEqual([{ added: 1797827755070, id: expect.stringMatching(/^[0-9a-f]{8}$/), collapsed: false }]);
  });

  it('falls back to the app when the user may not write it', async () => {
    m.user.mockResolvedValue(ok(403));
    m.app.mockResolvedValue(ok(200));
    expect(await pinSamplePanel('GHST-18')).toBe(true);
    expect(m.app).toHaveBeenCalledTimes(1);
  });

  it('is best effort: a refusal or a thrown error only means the panel is added by hand', async () => {
    m.user.mockResolvedValue(ok(403));
    m.app.mockResolvedValue(ok(400));
    expect(await pinSamplePanel('GHST-19')).toBe(false);
    m.user.mockRejectedValue(new Error('network down'));
    expect(await pinSamplePanel('GHST-19')).toBe(false);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(String(console.warn.mock.calls[0][0])).toContain('the panel was not added to GHST-19 (HTTP 400)');
  });

  it('does nothing without the app identity (tests, tunnels without context)', async () => {
    expect(await pinSamplePanel('GHST-20', { ident: null })).toBe(false);
    expect(m.user).not.toHaveBeenCalled();
    expect(m.app).not.toHaveBeenCalled();
  });
});
