// The gadget's resolver wrapper (static/gadget/src/api.js): a resolver `{ error }` becomes a thrown Error.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@forge/bridge', () => ({ invoke }));

import { api } from '../static/gadget/src/api.js';

describe('gadget api call', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('getFixRate sends the project key and window to getFixRate', async () => {
    invoke.mockResolvedValue({ rate: 0.5 });
    await expect(api.getFixRate('FAC', 90)).resolves.toEqual({ rate: 0.5 });
    expect(invoke).toHaveBeenCalledWith('getFixRate', { projectKey: 'FAC', days: 90 });
  });

  it('getWorstThumb sends the project and work item keys', async () => {
    invoke.mockResolvedValue(null);
    await expect(api.getWorstThumb('FAC', 'FAC-7')).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledWith('getWorstThumb', { projectKey: 'FAC', issueKey: 'FAC-7' });
  });

  it('listProjects passes arrays through untouched', async () => {
    invoke.mockResolvedValue([{ key: 'FAC' }]);
    await expect(api.listProjects()).resolves.toEqual([{ key: 'FAC' }]);
    expect(invoke).toHaveBeenCalledWith('listProjects', undefined);
  });

  it('a string error from the resolver rejects with that message', async () => {
    invoke.mockResolvedValue({ error: 'Not allowed' });
    await expect(api.listProjects()).rejects.toThrow('Not allowed');
  });

  it('an empty string error still rejects', async () => {
    invoke.mockResolvedValue({ error: '' });
    await expect(api.listProjects()).rejects.toBeInstanceOf(Error);
  });

  it('a non-string error field is returned as data', async () => {
    invoke.mockResolvedValue({ error: null, rate: 1 });
    await expect(api.listProjects()).resolves.toEqual({ error: null, rate: 1 });
    invoke.mockResolvedValue({ error: { code: 1 } });
    await expect(api.listProjects()).resolves.toEqual({ error: { code: 1 } });
  });

  it('a thrown invoke failure is passed on as is', async () => {
    invoke.mockRejectedValue(new Error('offline'));
    await expect(api.getFixRate('FAC', 30)).rejects.toThrow('offline');
  });
});
