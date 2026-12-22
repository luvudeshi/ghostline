// The app-written record behind the Done gate's honouring of Ghostline's own exempt label (#490).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() } }));
vi.mock('../src/pipeline/jira.js', () => ({
  requestJiraRaw: vi.fn(),
  route: (strings, ...values) => strings.reduce((out, str, i) => out + str + (i < values.length ? values[i] : ''), ''),
}));

const { kvs } = await import('@forge/kvs');
const { requestJiraRaw } = await import('../src/pipeline/jira.js');
const { appAccountId, writeExemptGrant, readExemptGrant, deleteExemptGrant } = await import('../src/security/exemptGrant.js');

const me = (accountId) => ({ ok: true, json: async () => ({ accountId }) });

beforeEach(() => {
  vi.clearAllMocks();
  kvs.get.mockResolvedValue(undefined);
  kvs.set.mockResolvedValue(undefined);
  kvs.delete.mockResolvedValue(undefined);
});

describe('the app\'s own account id', () => {
  it('is read from /myself once and cached in KVS', async () => {
    requestJiraRaw.mockResolvedValue(me('acc-app'));
    expect(await appAccountId()).toBe('acc-app');
    expect(kvs.set).toHaveBeenCalledWith('appaccountid', 'acc-app');
    kvs.get.mockResolvedValue('acc-app');
    requestJiraRaw.mockClear();
    expect(await appAccountId()).toBe('acc-app');
    expect(requestJiraRaw).not.toHaveBeenCalled();
  });

  it('is null (fail closed) when Jira refuses, answers oddly or throws', async () => {
    requestJiraRaw.mockResolvedValue({ ok: false });
    expect(await appAccountId()).toBeNull();
    requestJiraRaw.mockResolvedValue(me(undefined));
    expect(await appAccountId()).toBeNull();
    requestJiraRaw.mockRejectedValue(new Error('down'));
    expect(await appAccountId()).toBeNull();
    expect(kvs.set).not.toHaveBeenCalled();
  });
});

describe('the grant record', () => {
  it('stores the time and the app account id', async () => {
    requestJiraRaw.mockResolvedValue(me('acc-app'));
    expect(await writeExemptGrant(10001, '2026-12-20T10:00:00.000Z')).toBe(true);
    expect(kvs.set).toHaveBeenCalledWith('exemptgrant:10001', { at: '2026-12-20T10:00:00.000Z', appAccountId: 'acc-app' });
  });

  it('writes nothing when the app\'s account id is unknown', async () => {
    requestJiraRaw.mockResolvedValue({ ok: false });
    expect(await writeExemptGrant(10001, '2026-12-20T10:00:00.000Z')).toBe(false);
    expect(kvs.set).not.toHaveBeenCalledWith('exemptgrant:10001', expect.anything());
  });

  it('reads back, reads null when absent, and deletes', async () => {
    kvs.get.mockResolvedValue({ at: 'x', appAccountId: 'a' });
    expect(await readExemptGrant('10001')).toEqual({ at: 'x', appAccountId: 'a' });
    kvs.get.mockResolvedValue(undefined);
    expect(await readExemptGrant('10001')).toBeNull();
    await deleteExemptGrant('10001');
    expect(kvs.delete).toHaveBeenCalledWith('exemptgrant:10001');
  });
});
