// #80: the per-install AI spend guard (src/pipeline/budget.js) and its hook in callClaude.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const m = vi.hoisted(() => {
  const kv = new Map();
  return { kv, get: async (k) => (kv.has(k) ? JSON.parse(kv.get(k)) : undefined) };
});

vi.mock('@forge/kvs', () => {
  const kvs = {
    get: vi.fn(m.get),
    set: vi.fn(async (k, v) => void m.kv.set(k, JSON.stringify(v))),
    delete: vi.fn(async (k) => void m.kv.delete(k)),
    query: () => {
      let prefix = '';
      const q = {
        where: (_f, c) => ((prefix = c.value), q),
        limit: () => q,
        cursor: () => q,
        getMany: async () => ({ results: [...m.kv].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, value: JSON.parse(v) })) }),
      };
      return q;
    },
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});
vi.mock('@forge/api', () => ({ fetch: vi.fn() }));

const { kvs } = await import('@forge/kvs');
const { fetch } = await import('@forge/api');
const { withinBudget, budgetStatus, budgetFromSettings, readMonthSpend, RESERVE_MAX_PAGES, BUDGET_PAUSED_REASON, SPEND_READ_TIMEOUT_MS } = await import('../src/pipeline/budget.js');
const { callClaude, ClaudeUnavailableError, clientConfig } = await import('../src/pipeline/claude.js');
const { SPENDLOG_TTL, SETTINGS_KEY, DEFAULT_SETTINGS, spendKey, monthKey, withUsageScope, incrementUsage, _resetSettingsMemo, normalizeSettings } = await import('../src/settings.js');

const schema = { type: 'object', properties: { ok: { type: 'string' } }, required: ['ok'], additionalProperties: false };
const content = [{ type: 'text', text: 'hi' }];
const okResponse = () => ({
  ok: true,
  status: 200,
  json: async () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: '{"ok":"yes"}' }] }),
});

function setBudget(monthlyBudgetUsd) {
  m.kv.set(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, thresholds: { ...DEFAULT_SETTINGS.thresholds, monthlyBudgetUsd } }));
  _resetSettingsMemo();
}
const setSpend = (v) => m.kv.set(spendKey(), JSON.stringify(v));
const ledger = () => [...m.kv].filter(([k]) => k.startsWith('spendlog:')).map(([, v]) => JSON.parse(v).costUsd);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const spendReads = () => kvs.get.mock.calls.filter(([k]) => String(k).startsWith('spend:')).length;
/** KVS answers the spend total with `impl`, everything else normally. */
const spendGet = (impl) => kvs.get.mockImplementation((k) => (String(k).startsWith('spend:') ? impl(k) : m.get(k)));

beforeEach(() => {
  m.kv.clear();
  _resetSettingsMemo();
  kvs.get.mockReset();
  kvs.get.mockImplementation(m.get);
  kvs.set.mockClear();
  fetch.mockReset();
  clientConfig.retryBaseMs = 0;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('settings', () => {
  it('defaults: $40 a month per site, 150 work items per audit', () => {
    expect(DEFAULT_SETTINGS.thresholds).toMatchObject({ monthlyBudgetUsd: 40, maxAuditItems: 150 });
    expect(budgetFromSettings(DEFAULT_SETTINGS)).toBe(40);
    expect(budgetFromSettings({ thresholds: { monthlyBudgetUsd: 0 } })).toBe(0);
    expect(budgetFromSettings(null)).toBe(0);
  });

  it('validates both fields (0 = unlimited budget; cap 1-1000)', () => {
    expect(normalizeSettings({ thresholds: { monthlyBudgetUsd: 0, maxAuditItems: 1000 } }).errors).toEqual([]);
    const { errors } = normalizeSettings({ thresholds: { monthlyBudgetUsd: -5, maxAuditItems: 0 } });
    expect(errors.join(' ')).toMatch(/monthlyBudgetUsd must be a whole number between 0 and 10000/);
    expect(errors.join(' ')).toMatch(/maxAuditItems must be a whole number between 1 and 1000/);
  });
});

describe('withinBudget', () => {
  it('under budget, at budget, over budget', async () => {
    setSpend({ costUsd: 39.99 });
    expect(await withinBudget()).toEqual({ ok: true, budgetUsd: 40, spentUsd: 39.99 });
    setSpend({ costUsd: 40 });
    expect((await withinBudget()).ok).toBe(false);
    setSpend({ costUsd: 120 });
    expect((await withinBudget()).ok).toBe(false);
  });

  it('nothing spent yet this month is $0', async () => {
    expect(await withinBudget()).toEqual({ ok: true, budgetUsd: 40, spentUsd: 0 });
  });

  it('a budget of 0 is unlimited and reads no total', async () => {
    setBudget(0);
    setSpend({ costUsd: 10_000 });
    expect((await withinBudget()).ok).toBe(true);
    expect(spendReads()).toBe(0);
  });

  it('fails open on a malformed total', async () => {
    for (const bad of ['garbage', { costUsd: 'NaN' }, { costUsd: -3 }, [1, 2], { nope: 1 }]) {
      setSpend(bad);
      expect(await withinBudget()).toMatchObject({ ok: true, spentUsd: null });
    }
  });

  it('fails open when KVS errors, or never answers', async () => {
    setSpend({ costUsd: 999 });
    spendGet(async () => {
      throw new Error('KVS down');
    });
    expect(await withinBudget()).toMatchObject({ ok: true, spentUsd: null });

    await withinBudget(); // settings memoised before the fake clock starts
    vi.useFakeTimers();
    spendGet(() => new Promise(() => {}));
    const pending = withinBudget();
    await vi.advanceTimersByTimeAsync(SPEND_READ_TIMEOUT_MS + 10);
    expect(await pending).toMatchObject({ ok: true, spentUsd: null });
  });

  it('fails open when the settings read itself throws', async () => {
    setSpend({ costUsd: 999 });
    kvs.get.mockImplementation(async () => {
      throw new Error('KVS down');
    });
    expect((await withinBudget()).ok).toBe(true);
  });

  it('counts the calls already made in the job, reading the total on every call', async () => {
    setSpend({ costUsd: 39.9 });
    const results = await withUsageScope(async () => {
      const a = await withinBudget();
      // A call in this job cost about $0.06 (opus: 10k in + 1k out), not yet written to the total.
      await incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10_000, output_tokens: 1000 } });
      const b = await withinBudget();
      await incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10_000, output_tokens: 1000 } });
      const c = await withinBudget();
      return [a, b, c];
    });
    expect(results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(spendReads()).toBe(3); // one guard read per call; the job's usage is written to the ledger without a read
    expect(ledger()).toHaveLength(1);
    expect(sum(ledger())).toBeCloseTo(0.12, 6);
  });

  it('a failed read in a job fails open on every call', async () => {
    spendGet(async () => {
      throw new Error('KVS down');
    });
    await withUsageScope(async () => {
      for (let i = 0; i < 4; i++) expect((await withinBudget()).ok).toBe(true);
    });
    expect(spendReads()).toBe(4); // the job recorded no usage, so nothing is written at the end
  });

  it('two parallel jobs near the limit cannot both reserve the last dollars (#490)', async () => {
    setSpend({ costUsd: 39 });
    const reserved = () => [...m.kv.keys()].filter((k) => k.startsWith('spendres:'));
    const job = () => withUsageScope(async () => (await withinBudget({ estimateUsd: 0.8 })).ok);
    const [a, b] = await Promise.all([job(), job()]);
    // Each alone fits (39.8 < 40); together they would reach 40.6. At least one is refused.
    expect([a, b].filter(Boolean).length).toBeLessThan(2);
    expect(reserved()).toEqual([]); // reservations are gone once the jobs end
  });

  it('concurrent calls in one job each hold their own reservation, so they cannot both pass near the limit', async () => {
    setSpend({ costUsd: 39 });
    const oks = await withUsageScope(async () => {
      const g = await Promise.all([withinBudget({ estimateUsd: 0.8 }), withinBudget({ estimateUsd: 0.8 })]);
      expect([...m.kv.keys()].filter((k) => k.startsWith('spendres:'))).toHaveLength(g.filter((r) => r.ok).length); // an allowed call holds its own key; a refused one released it
      return g.map((r) => r.ok);
    });
    // Each alone fits (39.8 < 40); together 40.6. At most one may go.
    expect(oks.filter(Boolean).length).toBeLessThan(2);
  });

  it('settling one call leaves the job’s other in-flight call reserved', async () => {
    setSpend({ costUsd: 10 });
    await withUsageScope(async () => {
      const a = await withinBudget({ estimateUsd: 1 });
      const b = await withinBudget({ estimateUsd: 2 });
      await a.settle();
      const left = [...m.kv].filter(([k]) => k.startsWith('spendres:')).map(([, v]) => JSON.parse(v).costUsd);
      expect(left).toEqual([2]);
      await b.settle();
    });
  });

  it('two jobs finishing together both land in the month spend (no lost update)', async () => {
    const run = () => withUsageScope(() => incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10_000, output_tokens: 1000 } }));
    await Promise.all([run(), run(), run()]);
    expect(ledger()).toHaveLength(3);
    expect(await readMonthSpend(monthKey())).toBeCloseTo(0.18, 6);
  });

  it('the month spend is the ledger plus the legacy total', async () => {
    setSpend({ costUsd: 5 });
    m.kv.set('spendlog:' + monthKey() + ':a', JSON.stringify({ costUsd: 1.5 }));
    m.kv.set('spendlog:' + monthKey() + ':b', JSON.stringify({ costUsd: 2 }));
    expect(await readMonthSpend(monthKey())).toBe(8.5);
  });

  it('a reservation is held while a call is in flight and settles to the actual cost', async () => {
    setSpend({ costUsd: 10 });
    await withUsageScope(async () => {
      const g = await withinBudget({ estimateUsd: 2 });
      expect(JSON.parse(m.kv.get([...m.kv.keys()].find((k) => k.split(':').length === 4))).costUsd).toBe(2);
      await incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10_000, output_tokens: 1000 } });
      await g.settle();
      expect(JSON.parse(m.kv.get([...m.kv.keys()].find((k) => k.startsWith('spendres:')))).costUsd).toBeCloseTo(0.06, 6);
    });
  });

  it('another job’s reservation counts against this one, and an unset budget makes no reservation', async () => {
    m.kv.set('spendres:' + monthKey() + ':other', JSON.stringify({ costUsd: 39.5 }));
    expect((await withinBudget({ estimateUsd: 1 })).ok).toBe(false);
    setBudget(0);
    kvs.set.mockClear();
    expect((await withinBudget({ estimateUsd: 1 })).ok).toBe(true);
    expect(kvs.set).not.toHaveBeenCalled();
  });

  /** Swap kvs.query for one that serves `pages` reservation pages of 100 ($0.01 each) chained by cursors. */
  function pagedReservations(pages) {
    const real = kvs.query;
    kvs.query = () => {
      let prefix = '';
      let n = 0;
      const q = {
        where: (_f, c) => ((prefix = c.value), q),
        limit: () => q,
        cursor: (c) => ((n = Number(c)), q),
        getMany: async () =>
          prefix.startsWith('spendres:')
            ? { results: Array.from({ length: 100 }, (_, i) => ({ key: `spendres:x:${n}:${i}`, value: { costUsd: 0.01 } })), nextCursor: n + 1 < pages ? String(n + 1) : undefined }
            : { results: [] },
      };
      return q;
    };
    return () => (kvs.query = real);
  }

  it('reservations past five pages are still counted (#496)', async () => {
    setBudget(100);
    setSpend({ costUsd: 0 });
    const restore = pagedReservations(7); // 700 reservations x $0.01 = $7
    try {
      const g = await withinBudget({ estimateUsd: 1 });
      expect(g.spentUsd).toBeCloseTo(8, 6);
    } finally {
      restore();
    }
  });

  it('more reservation pages than the cap fails closed and logs', async () => {
    setBudget(100);
    setSpend({ costUsd: 0 });
    const restore = pagedReservations(RESERVE_MAX_PAGES + 1);
    try {
      expect((await withinBudget({ estimateUsd: 1 })).ok).toBe(false);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('treating the call as over budget'));
    } finally {
      restore();
    }
  });

  it('ledger entries carry a TTL longer than the month window, and the month total still sums them', async () => {
    expect(SPENDLOG_TTL).toEqual({ value: 40, unit: 'DAYS' });
    await withUsageScope(() => incrementUsage({ model: 'claude-opus-5-5', calls: 1, usage: { input_tokens: 10_000, output_tokens: 1000 } }));
    const call = kvs.set.mock.calls.find(([k]) => String(k).startsWith('spendlog:'));
    expect(call[2]).toEqual({ ttl: SPENDLOG_TTL });
    expect(await readMonthSpend(monthKey())).toBeCloseTo(0.06, 6);
  });

  it('readMonthSpend: missing = 0, malformed = null', async () => {
    expect(await readMonthSpend(monthKey())).toBe(0);
    setSpend({ costUsd: 12.5 });
    expect(await readMonthSpend(monthKey())).toBe(12.5);
    setSpend('x');
    expect(await readMonthSpend(monthKey())).toBeNull();
  });
});

describe('budgetStatus (admin page)', () => {
  it('spend against the budget with the 80% warning', async () => {
    setSpend({ costUsd: 19.684 });
    expect(await budgetStatus()).toMatchObject({ budgetUsd: 40, spentUsd: 19.68, warn: false, paused: false });
    setSpend({ costUsd: 32 });
    expect(await budgetStatus()).toMatchObject({ fraction: 0.8, warn: true, paused: false });
    setSpend({ costUsd: 41 });
    expect(await budgetStatus()).toMatchObject({ warn: true, paused: true });
    setBudget(0);
    expect(await budgetStatus()).toMatchObject({ budgetUsd: 0, spentUsd: 41, fraction: null, warn: false, paused: false });
  });
});

describe('callClaude', () => {
  it('over budget: throws a non-retryable budget error without any request', async () => {
    setSpend({ costUsd: 40 });
    const err = await callClaude({ system: 's', content, schema }).catch((e) => e);
    expect(err).toBeInstanceOf(ClaudeUnavailableError);
    expect(err.reason).toBe('budget');
    expect(err.message).toBe(BUDGET_PAUSED_REASON);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('under budget or with an unreadable total: calls Claude as before', async () => {
    fetch.mockResolvedValue(okResponse());
    setSpend({ costUsd: 1 });
    expect(await callClaude({ system: 's', content, schema })).toEqual({ ok: 'yes' });
    setSpend('garbage');
    expect(await callClaude({ system: 's', content, schema })).toEqual({ ok: 'yes' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a stand-alone call adds its cost to the month total', async () => {
    fetch.mockResolvedValue(okResponse());
    await callClaude({ system: 's', content, schema });
    expect(sum(ledger())).toBeGreaterThan(0);
  });
});
