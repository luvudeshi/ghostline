// Contract tests: admin settings resolver <-> static/admin UI. Real resolver, mocked Forge KVS / Jira / SQL.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ kv: new Map(), requestJira: vi.fn(), recentReviews: vi.fn(async () => []) }));

vi.mock('@forge/kvs', () => {
  const query = () => {
    const b = { where: () => b, limit: () => b, cursor: () => b, getMany: async () => ({ results: [] }) };
    return b;
  };
  const kvs = {
    get: async (k) => m.kv.get(k),
    set: async (k, v) => void m.kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void m.kv.delete(k),
    query,
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? String(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, fetch: vi.fn() };
});
vi.mock('../src/store/sql.js', () => ({
  recentReviews: m.recentReviews,
  computeCalibration: (d = []) => ({ threshold: 70, agreementRate: d.length ? 1 : null, total: d.length, decided: d.length, calibrated: d.length >= 3 }),
}));
vi.mock('../src/pipeline/jira.js', () => ({ searchJql: vi.fn(async () => []) }));

const { adminResolver, handleGetCalibrations } = await import('../src/resolvers/admin.js');
const { _resetSettingsMemo } = await import('../src/settings.js');
const call = (functionKey, payload) => adminResolver({ call: { functionKey, payload }, context: { accountId: 'adm' } }, {});
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
  m.kv.clear();
  _resetSettingsMemo();
  vi.clearAllMocks();
  m.recentReviews.mockResolvedValue([]);
  m.requestJira.mockImplementation(async () => ok({ permissions: { ADMINISTER: { havePermission: true } } }));
});

describe('ADM-1 user consent', () => {
  it('a NeedsAuthenticationError from the admin check propagates (Forge shows "Allow access"), not { code: forbidden }', async () => {
    const consent = Object.assign(new Error('Authentication required'), { name: 'NeedsAuthenticationError' });
    m.requestJira.mockRejectedValue(consent);
    await expect(call('getSettings', {})).rejects.toMatchObject({ name: 'NeedsAuthenticationError' });
  });
  it('a real non-admin still gets the forbidden screen', async () => {
    m.requestJira.mockResolvedValue(ok({ permissions: { ADMINISTER: { havePermission: false } } }));
    expect(await call('getSettings', {})).toMatchObject({ code: 'forbidden' });
  });
});

describe('ADM-4 unreadable reviewer history', () => {
  it('is an error row (the UI shows it), never a healthy "no decisions yet" project', async () => {
    m.recentReviews.mockRejectedValue(new Error('SQL timeout'));
    const r = await handleGetCalibrations({ payload: { projectKeys: ['FAC'] } });
    expect(r.calibrations).toEqual([{ projectKey: 'FAC', error: expect.stringMatching(/Reviewer history is unavailable.*SQL timeout/), passMinConfidence: 70 }]);
  });
  it('a healthy project carries the fields the calibration rows read (and no internal decision list)', async () => {
    m.recentReviews.mockResolvedValue([{ decision: 'approve', modelVerdict: 'pass', at: '2026-12-01T00:00:00Z' }]);
    const [row] = (await handleGetCalibrations({ payload: { projectKeys: ['FAC'] } })).calibrations;
    expect(row).toMatchObject({ projectKey: 'FAC', threshold: 70, total: 1, passMinConfidence: 70, resetAt: null });
    expect(row.error).toBeUndefined();
    expect(row.decisions).toBeUndefined();
    expect(row.exemplars).toBeUndefined();
  });
});
