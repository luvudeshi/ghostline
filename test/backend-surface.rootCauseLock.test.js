// The root-cause create lock (panelRootCause.js takeCreateLock / releaseCreateLock), against an in-memory
// KVS that behaves as the platform documents it: FAIL_IF_EXISTS conflicts, OVERRIDE + returnValue answers
// the previous value atomically, and an expired key is kept (read back, still conflicting) until purged.
// Every call yields to the event loop first, so concurrent callers interleave at each KVS call.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = new Map();
const ttls = new Map();
const tick = () => new Promise((r) => setImmediate(r));
const impls = {
  get: async (key) => {
    await tick();
    return store.has(key) ? structuredClone(store.get(key)) : undefined;
  },
  set: async (key, value, options) => {
    await tick();
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error('KEY_ALREADY_EXISTS');
    const previous = store.get(key);
    store.set(key, structuredClone(value));
    if (options?.ttl) ttls.set(key, options.ttl);
    if (options && 'returnValue' in options) return previous === undefined ? undefined : { key, value: structuredClone(previous) };
    return undefined;
  },
  delete: async (key) => {
    await tick();
    store.delete(key);
    ttls.delete(key);
  },
};
const fakeKvs = { get: vi.fn(impls.get), set: vi.fn(impls.set), delete: vi.fn(impls.delete) };
vi.mock('@forge/kvs', () => ({ kvs: fakeKvs, WhereConditions: {} }));
vi.mock('@forge/api', () => ({ default: { asUser: vi.fn(), asApp: vi.fn() }, route: (s) => s, storage: {} }));

const { takeCreateLock, releaseCreateLock, CREATE_LOCK_MS, LOCK_RELEASE_MARGIN_MS } = await import('../src/resolvers/panelRootCause.js');

const ISSUE = 'GHST-7';
const KEY = 'lock:rootcause:GHST-7';
const TTL = { value: CREATE_LOCK_MS / 1000, unit: 'SECONDS' };
const iso = (ms) => new Date(ms).toISOString();
let offset = 0;
const realNow = Date.now.bind(Date);

beforeEach(() => {
  store.clear();
  ttls.clear();
  offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
  for (const [name, f] of Object.entries(fakeKvs)) f.mockReset().mockImplementation(impls[name]);
});
afterEach(() => vi.restoreAllMocks());

describe('takeCreateLock', () => {
  it('takes a free lock with FAIL_IF_EXISTS and a TTL, and a second caller is refused while it is held', async () => {
    const mine = await takeCreateLock(ISSUE);
    expect(mine).toMatchObject({ token: expect.any(String) });
    expect(fakeKvs.set).toHaveBeenCalledWith(KEY, mine, { keyPolicy: 'FAIL_IF_EXISTS', ttl: TTL });
    expect(ttls.get(KEY)).toEqual(TTL);
    expect(Date.parse(mine.until) - Date.parse(mine.at)).toBe(CREATE_LOCK_MS);
    expect(await takeCreateLock(ISSUE)).toBeNull();
    expect(store.get(KEY).token).toBe(mine.token);
  });

  it('never deletes a lock for being old', async () => {
    store.set(KEY, { token: 'crashed', at: iso(realNow() - 120000), until: iso(realNow() - 60000) });
    expect(await takeCreateLock(ISSUE)).not.toBeNull();
    expect(fakeKvs.delete).not.toHaveBeenCalled();
  });

  it('a stale lock and two simultaneous clicks: exactly one takes it', async () => {
    store.set(KEY, { token: 'crashed', at: iso(realNow() - 120000), until: iso(realNow() - 60000) });
    const [a, b] = await Promise.all([takeCreateLock(ISSUE), takeCreateLock(ISSUE)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    // Whatever is stored now is live and carries a TTL; the crashed run's lock is gone.
    expect(store.get(KEY).token).not.toBe('crashed');
    expect(Date.parse(store.get(KEY).until)).toBeGreaterThan(Date.now());
    expect(ttls.get(KEY)).toEqual(TTL);
  });

  it('a stale lock and many simultaneous clicks: still exactly one', async () => {
    store.set(KEY, { token: 'crashed', at: iso(realNow() - 120000), until: iso(realNow() - 60000) });
    const got = await Promise.all(Array.from({ length: 8 }, () => takeCreateLock(ISSUE)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it('a lock written before tokens existed ({ at } only) expires CREATE_LOCK_MS after `at`', async () => {
    store.set(KEY, { at: iso(realNow() - CREATE_LOCK_MS + 10000) });
    expect(await takeCreateLock(ISSUE)).toBeNull();
    store.set(KEY, { at: iso(realNow() - CREATE_LOCK_MS - 1000) });
    const [a, b] = await Promise.all([takeCreateLock(ISSUE), takeCreateLock(ISSUE)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('a lock purged between the read and the write is simply taken', async () => {
    store.set(KEY, { token: 'crashed', at: iso(realNow() - 120000), until: iso(realNow() - 60000) });
    fakeKvs.set.mockImplementationOnce(async () => {
      await tick();
      store.delete(KEY); // the platform purged it just now; this write still lost to it
      throw new Error('KEY_ALREADY_EXISTS');
    });
    const mine = await takeCreateLock(ISSUE);
    expect(mine).not.toBeNull();
    expect(store.get(KEY).token).toBe(mine.token);
  });

  it('answers null, never throws, when KVS fails', async () => {
    fakeKvs.get.mockRejectedValue(new Error('kvs down'));
    fakeKvs.set.mockRejectedValue(new Error('kvs down'));
    await expect(takeCreateLock(ISSUE)).resolves.toBeNull();
  });
});

describe('releaseCreateLock', () => {
  it('deletes its own lock', async () => {
    const mine = await takeCreateLock(ISSUE);
    await releaseCreateLock(ISSUE, mine);
    expect(store.has(KEY)).toBe(false);
  });

  it('a slow run does not delete the lock a newer run took over', async () => {
    const slow = await takeCreateLock(ISSUE);
    offset = CREATE_LOCK_MS + 1000; // the slow run outlived its lock
    const newer = await takeCreateLock(ISSUE);
    expect(newer).not.toBeNull();
    await releaseCreateLock(ISSUE, slow);
    expect(store.get(KEY).token).toBe(newer.token);
    await releaseCreateLock(ISSUE, newer);
    expect(store.has(KEY)).toBe(false);
  });

  it('leaves a lock that is about to expire to its TTL (a delete then could land after a takeover)', async () => {
    const mine = await takeCreateLock(ISSUE);
    offset = CREATE_LOCK_MS - LOCK_RELEASE_MARGIN_MS + 1;
    await releaseCreateLock(ISSUE, mine);
    expect(store.get(KEY).token).toBe(mine.token);
    expect(fakeKvs.delete).not.toHaveBeenCalled();
  });

  it('does nothing without a lock, and never throws', async () => {
    await releaseCreateLock(ISSUE, null);
    const mine = await takeCreateLock(ISSUE);
    fakeKvs.get.mockRejectedValueOnce(new Error('kvs down'));
    await expect(releaseCreateLock(ISSUE, mine)).resolves.toBeUndefined();
    fakeKvs.delete.mockRejectedValueOnce(new Error('kvs down'));
    await expect(releaseCreateLock(ISSUE, mine)).resolves.toBeUndefined();
  });
});
