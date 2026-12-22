import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  requestJiraRaw: vi.fn(),
  route: (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), ''),
}));

import { requestJiraRaw } from '../src/pipeline/jira.js';
import { isProjectOpenToWorkspace, schemeBrowsableByAll, _resetAudienceCache } from '../src/graph/audience.js';

const ok = (body) => ({ ok: true, json: async () => body });
const scheme = (holder, permission = 'BROWSE_PROJECTS') => ok({ permissions: [{ permission, holder }] });
const serve = (schemeRes) =>
  requestJiraRaw.mockImplementation(async (path) => (String(path).includes('/project/') ? ok({ id: 7 }) : schemeRes));

beforeEach(() => {
  vi.clearAllMocks();
  _resetAudienceCache();
});

describe('isProjectOpenToWorkspace', () => {
  it('is true when any signed-in user or anyone can browse', async () => {
    serve(scheme({ type: 'applicationRole' }));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(true);
    _resetAudienceCache();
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
      _resetAudienceCache();
      serve(s);
      expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
    }
    expect(schemeBrowsableByAll(null)).toBe(false);
  });

  it('fails closed on a missing key, failed reads and thrown errors', async () => {
    expect(await isProjectOpenToWorkspace('')).toBe(false);
    requestJiraRaw.mockResolvedValue({ ok: false, status: 403 });
    expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
    _resetAudienceCache();
    requestJiraRaw.mockRejectedValue(new Error('down'));
    expect(await isProjectOpenToWorkspace('FAC')).toBe(false);
  });

  it('caches the answer per project', async () => {
    serve(scheme({ type: 'anyone' }));
    await isProjectOpenToWorkspace('FAC');
    await isProjectOpenToWorkspace('FAC');
    expect(requestJiraRaw).toHaveBeenCalledTimes(2);
  });
});
