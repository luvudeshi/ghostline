// static/gadget/src/nav.js openAudit: opens the Audit page, with the filter as its route when there is one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const router = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@forge/bridge', () => ({ router }));

import { openAudit } from '../static/gadget/src/nav.js';
import { pickProject } from '../static/gadget/src/lib/pickProject.js';
import { buildSearch, parseRoute } from '../static/audit/src/lib/route.js';

const plain = { target: 'module', moduleKey: 'ghostline-audit' };

const gadget = (f) => readFileSync(new URL(`../static/gadget/src/components/${f}`, import.meta.url), 'utf8');

describe('#503: the gadget hands its period to the audit page', () => {
  it('every link carries days', () => {
    const calls = ['FixRateView.jsx', 'Offenders.jsx', 'Worst.jsx'].flatMap((f) => gadget(f).match(/openAudit\(\{.*?\}\)/g));
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c).toMatch(/, days \}\)$/);
    expect(gadget('FixRateView.jsx')).toMatch(/<Offenders [^>]*days=\{days\}/);
    expect(gadget('FixRateView.jsx')).toMatch(/<Worst [^>]*days=\{days\}/);
  });
  it('the audit page reads it, drops a period it does not offer and never writes it back', () => {
    expect(parseRoute('/?project=FAC&days=90').days).toBe(90);
    for (const bad of ['', '7', 'x', '90.5']) expect(parseRoute(`?project=FAC&days=${bad}`)).not.toHaveProperty('days');
    expect(buildSearch({ project: 'FAC', days: 90 })).toBe('?project=FAC');
  });
});

describe('#503: the gadget settings start on a project that is in the list', () => {
  const list = [{ key: 'AAA' }, { key: 'FAC' }, { key: 'OPS' }];
  it('keeps the saved one, and replaces one that is gone', () => {
    expect(pickProject('OPS', list)).toBe('OPS');
    expect(pickProject('OLD', list)).toBe('FAC');
    expect(pickProject('OLD', [{ key: 'AAA' }])).toBe('AAA');
    expect(pickProject('', [...list, { key: 'GHST' }])).toBe('GHST');
    expect(pickProject('OLD', [])).toBe('');
  });
});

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
