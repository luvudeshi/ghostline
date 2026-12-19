// static/admin/src/api.js api.listProjects: always resolves to an array of projects.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@forge/bridge', () => ({ invoke, router: { open: vi.fn() } }));

import { api, ApiError } from '../static/admin/src/api.js';

describe('admin api.listProjects', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('returns a bare array as is', async () => {
    invoke.mockResolvedValue([{ key: 'FAC' }, { key: 'FLEET' }]);
    await expect(api.listProjects()).resolves.toEqual([{ key: 'FAC' }, { key: 'FLEET' }]);
    expect(invoke).toHaveBeenCalledWith('listProjects', {});
  });

  it('unwraps a { projects } object', async () => {
    invoke.mockResolvedValue({ projects: [{ key: 'FAC' }] });
    await expect(api.listProjects()).resolves.toEqual([{ key: 'FAC' }]);
  });

  it('falls back to an empty list when there are no projects', async () => {
    invoke.mockResolvedValue({});
    await expect(api.listProjects()).resolves.toEqual([]);
    invoke.mockResolvedValue({ projects: null });
    await expect(api.listProjects()).resolves.toEqual([]);
  });

  it('falls back to an empty list for a null or undefined result', async () => {
    invoke.mockResolvedValue(null);
    await expect(api.listProjects()).resolves.toEqual([]);
    invoke.mockResolvedValue(undefined);
    await expect(api.listProjects()).resolves.toEqual([]);
  });

  it('a resolver error still rejects', async () => {
    invoke.mockResolvedValue({ error: 'No access', projects: [] });
    await expect(api.listProjects()).rejects.toBeInstanceOf(ApiError);
  });
});
