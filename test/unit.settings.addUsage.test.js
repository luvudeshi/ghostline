import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { addUsage } = await import('../src/settings.js');

const NOW = new Date('2026-12-19T12:00:00.000Z');

describe('addUsage edge cases', () => {
  it('starts a fresh record for the current month from null', () => {
    const r = addUsage(null, {}, NOW);
    expect(r.month).toBe('2026-12');
    expect(r.updatedAt).toBe('2026-12-19T12:00:00.000Z');
    expect(r.verifications).toBe(0);
  });

  it('keeps an existing month', () => {
    expect(addUsage({ month: '2026-11' }, {}, NOW).month).toBe('2026-11');
  });

  it('ignores negative and non-numeric counts', () => {
    const r = addUsage(null, { verifications: -3, auditItems: 'x', calls: -1 }, NOW);
    expect(r.verifications).toBe(0);
    expect(r.auditItems).toBe(0);
    expect(r.calls).toBe(0);
  });

  it('records a latency of 0 but skips negative, NaN and null', () => {
    expect(addUsage(null, { latencyMs: 0 }, NOW).latencySamples).toBe(1);
    expect(addUsage(null, { latencyMs: -5 }, NOW).latencySamples).toBe(0);
    expect(addUsage(null, { latencyMs: 'slow' }, NOW).latencySamples).toBe(0);
    expect(addUsage(null, { latencyMs: null }, NOW).latencySamples).toBe(0);
  });

  it('rounds latency to whole milliseconds', () => {
    expect(addUsage(null, { latencyMs: 1234.6 }, NOW).latencyMsTotal).toBe(1235);
  });

  it('adds no per-model row for a model with no calls and no usage', () => {
    expect(addUsage(null, { model: 'claude-opus-5-5', verifications: 1 }, NOW).byModel).toEqual({});
  });

  it('adds a per-model row from usage alone', () => {
    const r = addUsage(null, { model: 'claude-sonnet-5-5', usage: { input_tokens: 1_000_000, output_tokens: 0 } }, NOW);
    expect(r.byModel['claude-sonnet-5-5']).toEqual({ calls: 0, inputTokens: 1_000_000, outputTokens: 0, costUsd: 2 });
    expect(r.costUsd).toBe(2);
  });

  it('does not change the record passed in', () => {
    const rec = { month: '2026-12', calls: 1, byModel: {} };
    addUsage(rec, { calls: 2, model: 'claude-opus-5-5' }, NOW);
    expect(rec).toEqual({ month: '2026-12', calls: 1, byModel: {} });
  });
});
