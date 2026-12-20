// The verify enqueue lock (src/store/verifyLock.js) against an in-memory KVS that behaves as the platform
// documents it (FAIL_IF_EXISTS conflicts, OVERRIDE + returnValue answers the previous value, an expired
// key is kept until purged). Every call yields first, so concurrent callers interleave at each KVS call.
// Also: the audit and gadget JQL use the status category KEY, which a localized site still matches.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = new Map();
let broken = false;
const tick = () => new Promise((r) => setImmediate(r));
const impls = {
  get: async (key) => {
    await tick();
    if (broken) throw new Error('KVS unavailable');
    return store.has(key) ? structuredClone(store.get(key)) : undefined;
  },
  set: async (key, value, options) => {
    await tick();
    if (broken) throw new Error('KVS unavailable');
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error('KEY_ALREADY_EXISTS');
    const previous = store.get(key);
    store.set(key, structuredClone(value));
    if (options && 'returnValue' in options) return previous === undefined ? undefined : { key, value: structuredClone(previous) };
    return undefined;
  },
  delete: async (key) => {
    await tick();
    if (broken) throw new Error('KVS unavailable');
    store.delete(key);
  },
};
const fakeKvs = { get: vi.fn(impls.get), set: vi.fn(impls.set), delete: vi.fn(impls.delete) };
vi.mock('@forge/kvs', () => ({ kvs: fakeKvs, WhereConditions: {} }));

const { takeVerifyLock, releaseVerifyLock, verifyLockKey, VERIFY_LOCK_MS } = await import('../src/store/verifyLock.js');
const { parseJql } = await import('./integration/fakes/jira.js');
const { auditJql } = await import('../src/jobs/audit.js');
const { fixRateJql } = await import('../src/resolvers/gadget.js');

const KEY = verifyLockKey('fac-7', '42');
let offset = 0;
const realNow = Date.now.bind(Date);

beforeEach(() => {
  store.clear();
  broken = false;
  offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
  for (const [name, f] of Object.entries(fakeKvs)) f.mockReset().mockImplementation(impls[name]);
});
afterEach(() => vi.restoreAllMocks());

describe('verify enqueue lock', () => {
  it('is keyed by work item and AFTER photo, with a TTL sized to the verify budget', async () => {
    expect(KEY).toBe('lock:verify:FAC-7:42');
    expect(verifyLockKey('FAC-7', null)).toBe('lock:verify:FAC-7:latest');
    const { held, lock } = await takeVerifyLock('FAC-7', '42');
    expect(held).toBe(false);
    expect(fakeKvs.set).toHaveBeenCalledWith(KEY, lock, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: VERIFY_LOCK_MS / 1000, unit: 'SECONDS' } });
    expect(Date.parse(lock.until) - Date.parse(lock.at)).toBe(VERIFY_LOCK_MS);
    // Another photo of the same work item is a different check.
    expect((await takeVerifyLock('FAC-7', '43')).held).toBe(false);
  });

  it('of two requests at the same moment exactly one takes it', async () => {
    const results = await Promise.all([takeVerifyLock('FAC-7', '42'), takeVerifyLock('FAC-7', '42'), takeVerifyLock('FAC-7', '42')]);
    expect(results.filter((r) => r.held === false && r.lock)).toHaveLength(1);
    expect(results.filter((r) => r.held === true)).toHaveLength(2);
  });

  it('is released only by its own token, and can then be taken again', async () => {
    const { lock } = await takeVerifyLock('FAC-7', '42');
    await releaseVerifyLock('FAC-7', '42', { ...lock, token: 'someone-else' });
    expect(store.has(KEY)).toBe(true);
    await releaseVerifyLock('FAC-7', '42', lock);
    expect(store.has(KEY)).toBe(false);
    expect((await takeVerifyLock('FAC-7', '42')).held).toBe(false);
  });

  it('an expired lock KVS has not purged yet is taken over; one about to expire is left to expire', async () => {
    const { lock } = await takeVerifyLock('FAC-7', '42');
    offset = VERIFY_LOCK_MS + 1000;
    const next = await takeVerifyLock('FAC-7', '42');
    expect(next.held).toBe(false);
    expect(next.lock.token).not.toBe(lock.token);
    // The old owner's late release leaves the new lock alone.
    await releaseVerifyLock('FAC-7', '42', lock);
    expect(store.get(KEY).token).toBe(next.lock.token);
    offset += VERIFY_LOCK_MS - 1000;
    await releaseVerifyLock('FAC-7', '42', next.lock);
    expect(store.has(KEY)).toBe(true);
  });

  it('never blocks a verification on its own account: KVS down -> go ahead without a lock; release never throws', async () => {
    broken = true;
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: false, lock: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(releaseVerifyLock('FAC-7', '42', { token: 't', until: new Date(Date.now() + 60000).toISOString() })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    await expect(releaseVerifyLock('FAC-7', '42', null)).resolves.toBeUndefined();
  });
});

describe('Done JQL is locale-independent', () => {
  const done = (categoryName) => ({
    key: 'FAC-1',
    fields: { project: { key: 'FAC' }, labels: [], resolutiondate: new Date().toISOString(), status: { name: 'Erledigt', statusCategory: { id: 3, key: 'done', name: categoryName } } },
  });
  it.each([['audit', auditJql('FAC', 90)], ['gadget', fixRateJql('FAC', 90).done]])('%s JQL matches a Done item on an English or a German site', (_, jql) => {
    expect(jql).toContain('statusCategory = done');
    const { where } = parseJql(jql, (msg) => {
      throw new Error(msg);
    });
    expect(where(done('Done'))).toBe(true);
    expect(where(done('Fertig'))).toBe(true);
    expect(where({ ...done('Fertig'), fields: { ...done('Fertig').fields, status: { name: 'Offen', statusCategory: { id: 2, key: 'new', name: 'Zu erledigen' } } } })).toBe(false);
  });
});

describe('verify enqueue lock: takeover and degraded KVS', () => {
  const iso = (ms) => new Date(ms).toISOString();

  it('of two requests racing for an expired, unpurged lock exactly one takes it over', async () => {
    const { lock: stale } = await takeVerifyLock('FAC-7', '42');
    offset = VERIFY_LOCK_MS + 1000;
    const results = await Promise.all([takeVerifyLock('FAC-7', '42'), takeVerifyLock('FAC-7', '42'), takeVerifyLock('FAC-7', '42')]);
    const winners = results.filter((r) => r.held === false && r.lock);
    expect(winners).toHaveLength(1);
    expect(results.filter((r) => r.held === true)).toHaveLength(2);
    expect(winners[0].lock.token).not.toBe(stale.token);
    // What stays stored is a live lock of this race (a losing swap may have replaced the winner's
    // value; it then expires on its own), never the stale one: a fourth request still stands back.
    expect(store.get(KEY).token).not.toBe(stale.token);
    expect(Date.parse(store.get(KEY).until)).toBeGreaterThan(Date.now());
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: true });
  });

  it('a lock written without `until` counts for VERIFY_LOCK_MS from `at`; one without a token never counts', async () => {
    store.set(KEY, { token: 'legacy', at: iso(Date.now()) });
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: true });
    offset = VERIFY_LOCK_MS - 1000;
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: true });
    offset = VERIFY_LOCK_MS + 1000;
    const taken = await takeVerifyLock('FAC-7', '42');
    expect(taken.held).toBe(false);
    expect(store.get(KEY).token).toBe(taken.lock.token);

    // No token: nobody could ever release it, so it must not block a verification for its whole TTL.
    store.set(KEY, { at: iso(Date.now()), until: iso(Date.now() + VERIFY_LOCK_MS) });
    const next = await takeVerifyLock('FAC-7', '42');
    expect(next.held).toBe(false);
    expect(next.lock.token).toEqual(expect.any(String));
  });

  it('a refused create with nothing held falls back to the atomic swap; a refused swap goes ahead without a lock', async () => {
    fakeKvs.set.mockImplementationOnce(async () => {
      throw new Error('KVS 500');
    });
    const r = await takeVerifyLock('FAC-7', '42');
    expect(r.held).toBe(false);
    expect(r.lock).toEqual(expect.objectContaining({ token: expect.any(String) }));
    expect(fakeKvs.set).toHaveBeenLastCalledWith(KEY, r.lock, expect.objectContaining({ keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' }));

    store.clear();
    fakeKvs.set.mockImplementation(async () => {
      throw new Error('KVS 500');
    });
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: false, lock: null });
  });

  it('a lock held by another request found on the second read is answered "held", never swapped', async () => {
    // Between this request's first read and its create, another request took the lock.
    const other = { token: 'other', at: iso(Date.now()), until: iso(Date.now() + VERIFY_LOCK_MS) };
    fakeKvs.get.mockImplementationOnce(async () => undefined);
    store.set(KEY, other);
    expect(await takeVerifyLock('FAC-7', '42')).toEqual({ held: true });
    expect(store.get(KEY)).toEqual(other);
    expect(fakeKvs.set.mock.calls.filter(([, , o]) => o?.keyPolicy === 'OVERRIDE')).toHaveLength(0);
  });

  it('a lock taken without `until` is released by its owner while it has time left', async () => {
    const mine = { token: 'mine', at: iso(Date.now()) };
    store.set(KEY, mine);
    await releaseVerifyLock('FAC-7', '42', mine);
    expect(store.has(KEY)).toBe(false);
  });
});
