// static/gadget/src/nav.js openAudit: opens the Audit page, with the filter as its route when there is one.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const router = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@forge/bridge', () => ({ router }));

import { openAudit } from '../static/gadget/src/nav.js';

const plain = { target: 'module', moduleKey: 'ghostline-audit' };

describe('openAudit', () => {
  beforeEach(() => {
    router.open.mockReset();
  });

  it('no filter: opens the Audit page with no path', async () => {
    router.open.mockResolvedValue(undefined);
    await openAudit();
    expect(router.open).toHaveBeenCalledTimes(1);
    expect(router.open).toHaveBeenCalledWith(plain);
  });

  it('puts the filter in the route as a query string', async () => {
    router.open.mockResolvedValue(undefined);
    await openAudit({ project: 'FAC', status: 'fail' });
    expect(router.open).toHaveBeenCalledWith({ ...plain, path: '/?project=FAC&status=fail' });
  });

  it('leaves out null, undefined and empty values', async () => {
    router.open.mockResolvedValue(undefined);
    await openAudit({ project: 'FAC', assignee: null, status: '', extra: undefined });
    expect(router.open).toHaveBeenCalledWith({ ...plain, path: '/?project=FAC' });
  });

  it('an all-empty filter opens the page plain', async () => {
    router.open.mockResolvedValue(undefined);
    await openAudit({ project: '', assignee: null });
    expect(router.open).toHaveBeenCalledWith(plain);
  });

  it('encodes values', async () => {
    router.open.mockResolvedValue(undefined);
    await openAudit({ assignee: 'A B&C' });
    expect(router.open).toHaveBeenCalledWith({ ...plain, path: '/?assignee=A+B%26C' });
  });

  it('when the filtered route is rejected, opens the page unfiltered', async () => {
    router.open.mockRejectedValueOnce(new Error('bad path')).mockResolvedValueOnce(undefined);
    await expect(openAudit({ project: 'FAC' })).resolves.toBeUndefined();
    expect(router.open).toHaveBeenCalledTimes(2);
    expect(router.open).toHaveBeenLastCalledWith(plain);
  });

  it('never rejects, even when both opens fail', async () => {
    router.open.mockRejectedValue(new Error('no'));
    await expect(openAudit({ project: 'FAC' })).resolves.toBeUndefined();
    expect(router.open).toHaveBeenCalledTimes(2);
  });

  it('a rejected plain open is not retried', async () => {
    router.open.mockRejectedValue(new Error('no'));
    await expect(openAudit()).resolves.toBeUndefined();
    expect(router.open).toHaveBeenCalledTimes(1);
  });
});
