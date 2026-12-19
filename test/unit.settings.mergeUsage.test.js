import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { mergeUsage } = await import('../src/settings.js');

describe('mergeUsage edge cases', () => {
  it('returns an empty record for two nulls', () => {
    expect(mergeUsage(null, null)).toEqual({
      month: null,
      verifications: 0,
      auditItems: 0,
      latencyMsTotal: 0,
      latencySamples: 0,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      byModel: {},
      updatedAt: null,
    });
  });

  it('treats arrays and strings as empty records', () => {
    const r = mergeUsage([1, 2], 'x');
    expect(r.calls).toBe(0);
    expect(r.month).toBeNull();
  });

  it('takes the first month that is set', () => {
    expect(mergeUsage({ month: '2026-11' }, { month: '2026-12' }).month).toBe('2026-11');
    expect(mergeUsage({}, { month: '2026-12' }).month).toBe('2026-12');
  });

  it('counts non-numeric fields as zero', () => {
    const r = mergeUsage({ calls: 'abc', verifications: '2' }, { calls: 3, verifications: null });
    expect(r.calls).toBe(3);
    expect(r.verifications).toBe(2);
  });

  it('rounds cost to six decimals', () => {
    expect(mergeUsage({ costUsd: 0.1 }, { costUsd: 0.2 }).costUsd).toBe(0.3);
    expect(mergeUsage({ costUsd: 0.0000004 }, { costUsd: 0 }).costUsd).toBe(0);
  });

  it('sums per-model rows and skips malformed ones', () => {
    const r = mergeUsage(
      { byModel: { a: { calls: 1, inputTokens: 10, outputTokens: 5, costUsd: 0.5 }, bad: 'x' } },
      { byModel: { a: { calls: 2, costUsd: 0.25 }, b: { calls: 1 } } },
    );
    expect(r.byModel).toEqual({
      a: { calls: 3, inputTokens: 10, outputTokens: 5, costUsd: 0.75 },
      b: { calls: 1, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
  });

  it('keeps the later valid updatedAt and ignores invalid ones', () => {
    expect(mergeUsage({ updatedAt: '2026-12-01T00:00:00.000Z' }, { updatedAt: '2026-12-02T00:00:00.000Z' }).updatedAt).toBe('2026-12-02T00:00:00.000Z');
    expect(mergeUsage({ updatedAt: 'not a date' }, { updatedAt: '2026-01-01T00:00:00.000Z' }).updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(mergeUsage({ updatedAt: 5 }, {}).updatedAt).toBeNull();
  });

  it('does not change its inputs', () => {
    const a = { calls: 1, byModel: { m: { calls: 1 } } };
    mergeUsage(a, a);
    expect(a).toEqual({ calls: 1, byModel: { m: { calls: 1 } } });
  });
});
