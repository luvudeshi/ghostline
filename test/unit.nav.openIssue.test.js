// static/gadget/src/nav.js openIssue: opens Jira's issue view, falls back to the browse URL.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const router = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@forge/bridge', () => ({ router }));

import { openIssue } from '../static/gadget/src/nav.js';

describe('openIssue', () => {
  beforeEach(() => {
    router.open.mockReset();
  });

  it('opens the issue target', async () => {
    router.open.mockResolvedValue(undefined);
    await openIssue('FAC-12');
    expect(router.open).toHaveBeenCalledTimes(1);
    expect(router.open).toHaveBeenCalledWith({ target: 'issue', issueKey: 'FAC-12' });
  });

  it('falls back to the browse URL when the target is rejected', async () => {
    router.open.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(undefined);
    await openIssue('FAC-12');
    expect(router.open).toHaveBeenCalledTimes(2);
    expect(router.open).toHaveBeenLastCalledWith('/browse/FAC-12');
  });

  it('encodes the key in the browse URL', async () => {
    router.open.mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(undefined);
    await openIssue('A B/1');
    expect(router.open).toHaveBeenLastCalledWith('/browse/A%20B%2F1');
  });

  it('never rejects, even when both opens fail', async () => {
    router.open.mockRejectedValue(new Error('no'));
    await expect(openIssue('FAC-1')).resolves.toBeUndefined();
  });

  it('works when the router returns a plain value', async () => {
    router.open.mockReturnValue(undefined);
    await expect(openIssue('FAC-1')).resolves.toBeUndefined();
    expect(router.open).toHaveBeenCalledTimes(1);
  });
});
