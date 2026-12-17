// End-to-end wiring for "Publish to Confluence": the REAL src/index.js -> resolvers/audit.js ->
// resolvers/confluence.js -> confluence/publish.js chain (including the audit.js <-> publish.js
// import cycle and the real assertProjectAccess / UserError copy), plus Forge schema validation of
// manifest.yml (the same FullValidationProcessor `forge lint` runs). Only the network is mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ requestJira: vi.fn(), requestConfluence: vi.fn() }));

vi.mock('@forge/api', async () => {
  const actual = await vi.importActual('@forge/api');
  const user = () => ({ requestJira: m.requestJira, requestConfluence: m.requestConfluence });
  const api = { ...actual.default, asUser: user, asApp: user };
  return { ...actual, default: api, asUser: user, asApp: user };
});

const res = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const call = (resolver, functionKey, payload) => resolver({ call: { functionKey, payload }, context: {} }, {});

describe('Confluence publish wiring through src/index.js', () => {
  beforeEach(() => vi.clearAllMocks());

  it('auditResolver exposes publishReport and listConfluenceSpaces with real access checks', async () => {
    const { auditResolver } = await import('../src/index.js');
    expect(typeof auditResolver).toBe('function');

    // No BROWSE_PROJECTS: the real assertProjectAccess refuses before anything touches Confluence.
    m.requestJira.mockResolvedValue(res({ permissions: { BROWSE_PROJECTS: { havePermission: false } } }));
    const denied = await call(auditResolver, 'publishReport', { projectKey: 'FAC', spaceKey: 'OPS' });
    expect(denied).toEqual({ error: expect.stringMatching(/Project FAC was not found or you do not have access/) });
    expect(m.requestConfluence).not.toHaveBeenCalled();

    // Invalid project key: the real validator's message, still as {error}.
    const bad = await call(auditResolver, 'publishReport', { projectKey: '../x', spaceKey: 'OPS' });
    expect(bad.error).toEqual(expect.any(String));

    // With access but no space: nothing is published and the user is asked to choose.
    m.requestJira.mockResolvedValue(res({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }));
    const noSpace = await call(auditResolver, 'publishReport', { projectKey: 'FAC' });
    expect(noSpace.error).toMatch(/Choose the Confluence space/);
    expect(m.requestConfluence).not.toHaveBeenCalled();

    // Confluence not connected: Forge throws -> a clear {error}, never an exception.
    m.requestConfluence.mockRejectedValue(new Error('Confluence is not connected'));
    const spaces = await call(auditResolver, 'listConfluenceSpaces', {});
    expect(spaces.error).toMatch(/could not reach Confluence/);
  });
});

describe('manifest.yml against the Forge schema', () => {
  it('passes @forge/manifest full validation (what forge lint / deploy enforce)', async () => {
    const { FullValidationProcessor } = await import('@forge/manifest');
    const { fileURLToPath } = await import('node:url');
    const result = await new FullValidationProcessor({}).process(fileURLToPath(new URL('../manifest.yml', import.meta.url)));
    const errors = (result.errors || []).filter((e) => e.level !== 'warning').map((e) => `line ${e.line}: ${e.message}`);
    expect(errors).toEqual([]);
    expect(result.success).toBe(true);

    const { modules, app } = result.manifestObject.typedContent;
    const action = modules.action.find((a) => a.key === 'publish-audit-report');
    expect(action.description.length).toBeLessThanOrEqual(255);
    // Multi-product (Confluence optional) is intentionally disabled — see manifest.yml comment / issue #23.
    expect(app.compatibility).toBeUndefined();
  }, 30000);
});
