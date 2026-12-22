import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  requestJiraRaw: vi.fn(),
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
}));

import { requestJiraRaw } from '../src/pipeline/jira.js';
import { isProjectOpenToWorkspace, schemeBrowsableByAll } from '../src/graph/audience.js';

const ok = (body) => ({ ok: true, json: async () => body });
const scheme = (holder, permission = 'BROWSE_PROJECTS') => ok({ permissions: [{ permission, holder }] });
const serve = (schemeRes) =>
  requestJiraRaw.mockImplementation(async (path) => (String(path).includes('/project/') ? ok({ id: 7 }) : schemeRes));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isProjectOpenToWorkspace', () => {
  it('is true when any signed-in user or anyone can browse', async () => {
    serve(scheme({ type: 'applicationRole' }));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(true);
      serve(scheme({ type: 'anyone' }));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(true);
  });

  it('is false for group, role, user, specific application role or other permissions', async () => {
    for (const s of [
      scheme({ type: 'group', parameter: 'devs' }),
      scheme({ type: 'projectRole', parameter: '10002' }),
      scheme({ type: 'applicationRole', parameter: 'jira-software' }),
      scheme({ type: 'anyone' }, 'EDIT_ISSUES'),
    ]) {
          serve(s);
      expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
    }
    expect(schemeBrowsableByAll(null)).toBe(false);
  });

  it('fails closed on a missing key, failed reads and thrown errors', async () => {
    expect(await isProjectOpenToWorkspace('')).toBe(false);
    requestJiraRaw.mockResolvedValue({ ok: false, status: 403 });
    expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
      requestJiraRaw.mockRejectedValue(new Error('down'));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
  });

  it('does not cache: a scheme that becomes restricted shows on the next call', async () => {
    serve(scheme({ type: 'anyone' }));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(true);
    serve(scheme({ type: 'group', parameter: 'devs' }));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
  });
});
