// static/admin/src/api.js openUrl: opens through the Forge router, falls back to window.open.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const router = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@forge/bridge', () => ({ invoke: vi.fn(), router }));

import { openUrl } from '../static/admin/src/api.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('openUrl', () => {
  let winOpen;
  beforeEach(() => {
    router.open.mockReset();
    winOpen = vi.fn();
    vi.stubGlobal('window', { open: winOpen });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the URL with the router', async () => {
    router.open.mockResolvedValue(undefined);
    openUrl('https://x.atlassian.net/browse/FAC-1');
    await flush();
    expect(router.open).toHaveBeenCalledWith('https://x.atlassian.net/browse/FAC-1');
    expect(winOpen).not.toHaveBeenCalled();
  });

  it('stops the default click action when given an event', () => {
    router.open.mockResolvedValue(undefined);
    const e = { preventDefault: vi.fn() };
    openUrl('/a', e);
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('works without an event', () => {
    router.open.mockResolvedValue(undefined);
    expect(() => openUrl('/a')).not.toThrow();
  });

  it('falls back to a new tab when the router rejects', async () => {
    router.open.mockRejectedValue(new Error('denied'));
    openUrl('/b');
    await flush();
    expect(winOpen).toHaveBeenCalledWith('/b', '_blank', 'noopener');
  });

  it('swallows a failing window.open in the fallback', async () => {
    router.open.mockRejectedValue(new Error('denied'));
    winOpen.mockImplementation(() => {
      throw new Error('blocked');
    });
    openUrl('/c');
    await flush();
    expect(winOpen).toHaveBeenCalledTimes(1);
  });
});
