// The admin resolver wrapper (static/admin/src/api.js): resolver errors become ApiError rejections.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@forge/bridge', () => ({ invoke, router: { open: vi.fn() } }));

import { api, ApiError } from '../static/admin/src/api.js';

describe('admin api call', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('returns the resolver result when there is no error', async () => {
    invoke.mockResolvedValue({ settings: { a: 1 } });
    await expect(api.getSettings()).resolves.toEqual({ settings: { a: 1 } });
    expect(invoke).toHaveBeenCalledWith('getSettings', {});
  });

  it('saveSettings sends the settings and a null expectedUpdatedAt by default', async () => {
    invoke.mockResolvedValue({ ok: true });
    await api.saveSettings({ x: 1 });
    expect(invoke).toHaveBeenCalledWith('saveSettings', { settings: { x: 1 }, expectedUpdatedAt: null });
    await api.saveSettings({ x: 1 }, '2026-12-01T00:00:00Z');
    expect(invoke).toHaveBeenLastCalledWith('saveSettings', { settings: { x: 1 }, expectedUpdatedAt: '2026-12-01T00:00:00Z' });
  });

  it('a resolver error rejects with an ApiError carrying code and field errors', async () => {
    invoke.mockResolvedValue({ error: 'Someone else saved', code: 'conflict', errors: [{ field: 'a' }] });
    const err = await api.getSettings().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: 'Someone else saved', code: 'conflict', errors: [{ field: 'a' }] });
  });

  it('drops a missing code and a non-array errors field to null', async () => {
    invoke.mockResolvedValue({ error: 'Bad', errors: 'nope' });
    const err = await api.getUsage().catch((e) => e);
    expect(err).toMatchObject({ message: 'Bad', code: null, errors: null });
  });

  it('an empty error string is not treated as an error', async () => {
    invoke.mockResolvedValue({ error: '', ok: true });
    await expect(api.testConnection()).resolves.toEqual({ error: '', ok: true });
  });

  it('arrays and non-objects pass through', async () => {
    invoke.mockResolvedValue(['a']);
    await expect(api.getSetupStatus()).resolves.toEqual(['a']);
    invoke.mockResolvedValue(null);
    await expect(api.getSetupStatus()).resolves.toBeNull();
  });

  it('a failed invoke becomes an ApiError with its message', async () => {
    invoke.mockRejectedValue(new Error('network down'));
    const err = await api.getSettings().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe('network down');
    expect(err.code).toBeNull();
  });

  it('a failed invoke with no message gives the plain retry line', async () => {
    invoke.mockRejectedValue({});
    await expect(api.resetCalibration('FAC')).rejects.toThrow('Could not reach Ghostline. Try again in a moment.');
    expect(invoke).toHaveBeenCalledWith('resetCalibration', { projectKey: 'FAC' });
  });
});
