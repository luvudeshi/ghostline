import { describe, it, expect } from 'vitest';
import { rowToItem } from '../src/store/sql.js';

describe('rowToItem', () => {
  it('maps a full row and parses its JSON columns', () => {
    const item = rowToItem({
      runId: 'run-1',
      issueKey: 'OPS-1',
      summary: 'Fix leak',
      assignee: 'Sam',
      verdict: 'fail',
      confidence: '0.82',
      flags: '[{"code":"exif_mismatch"}]',
      reasons: '["still wet"]',
      beforeId: '10',
      afterId: '11',
      recurrenceOf: '[{"issueKey":"OPS-0"}]',
      createdAt: '2026-12-01T00:00:00Z',
      evidence: '{"x":1}',
    });
    expect(item).toEqual({
      runId: 'run-1',
      issueKey: 'OPS-1',
      summary: 'Fix leak',
      assignee: 'Sam',
      verdict: 'fail',
      override: false,
      confidence: 0.82,
      flags: [{ code: 'exif_mismatch' }],
      reasons: ['still wet'],
      beforeId: '10',
      afterId: '11',
      recurrenceOf: [{ issueKey: 'OPS-0' }],
      createdAt: '2026-12-01T00:00:00Z',
      evidence: { x: 1 },
    });
  });

  it('fills defaults for a sparse row', () => {
    expect(rowToItem({ runId: 'r', issueKey: 'OPS-2' })).toEqual({
      runId: 'r',
      issueKey: 'OPS-2',
      summary: '',
      assignee: null,
      verdict: null,
      override: false,
      confidence: null,
      flags: [],
      reasons: [],
      beforeId: null,
      afterId: null,
      recurrenceOf: null,
      createdAt: undefined,
      evidence: null,
    });
  });

  it('marks reviewer overrides', () => {
    expect(rowToItem({ verdict: 'override_pass' })).toMatchObject({ verdict: 'pass', override: true });
  });

  it('keeps a confidence of 0', () => {
    expect(rowToItem({ confidence: 0 }).confidence).toBe(0);
  });

  it('falls back when a JSON column is broken or empty', () => {
    const item = rowToItem({ flags: '{not json', reasons: '', recurrenceOf: 'nope', evidence: '' });
    expect(item.flags).toEqual([]);
    expect(item.reasons).toEqual([]);
    expect(item.recurrenceOf).toBeNull();
    expect(item.evidence).toBeNull();
  });

  it('passes through columns the driver already parsed', () => {
    const flags = [{ code: 'reused' }];
    expect(rowToItem({ flags }).flags).toBe(flags);
  });
});
