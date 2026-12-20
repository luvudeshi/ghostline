import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { spendFromStored } = await import('../src/settings.js');

describe('spendFromStored', () => {
  it('reads the dollar amount from a stored total', () => {
    expect(spendFromStored({ costUsd: 1.25, updatedAt: '2026-12-01T00:00:00Z' })).toBe(1.25);
  });

  it('accepts zero and a numeric string', () => {
    expect(spendFromStored({ costUsd: 0 })).toBe(0);
    expect(spendFromStored({ costUsd: '3.5' })).toBe(3.5);
  });

  it('treats a missing value as nothing spent yet', () => {
    expect(spendFromStored(undefined)).toBe(0);
    expect(spendFromStored(null)).toBe(0);
  });

  it('returns null for values that are not plain objects', () => {
    expect(spendFromStored(5)).toBeNull();
    expect(spendFromStored('5')).toBeNull();
    expect(spendFromStored([{ costUsd: 1 }])).toBeNull();
  });

  it('returns null for a negative, missing or non-numeric amount', () => {
    expect(spendFromStored({ costUsd: -0.01 })).toBeNull();
    expect(spendFromStored({})).toBeNull();
    expect(spendFromStored({ costUsd: 'abc' })).toBeNull();
    expect(spendFromStored({ costUsd: Infinity })).toBeNull();
  });
});
