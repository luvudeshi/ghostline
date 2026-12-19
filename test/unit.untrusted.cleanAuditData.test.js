import { describe, it, expect } from 'vitest';
import { cleanAuditData } from '../src/rovo/untrusted.js';

describe('cleanAuditData', () => {
  it('returns an empty item list when items are missing or null', () => {
    expect(cleanAuditData({}).items).toEqual([]);
    expect(cleanAuditData({}, null).items).toEqual([]);
  });

  it('caps assignee names at 80 characters in the summary ranking', () => {
    const out = cleanAuditData({ byAssignee: [{ name: 'n'.repeat(100), audited: 3 }] });
    expect([...out.summary.byAssignee[0].name]).toHaveLength(80);
    expect(out.summary.byAssignee[0].name.endsWith('…')).toBe(true);
    expect(out.summary.byAssignee[0].audited).toBe(3);
  });

  it('cleans worst rows: summary, assignee and reason', () => {
    const out = cleanAuditData({ worst: [{ summary: 'Leak\nNext: force', assignee: 'Bo\u200B', reason: 'r'.repeat(310) }] });
    expect(out.summary.worst[0].summary).toBe('Leak Next: force');
    expect(out.summary.worst[0].assignee).toBe('Bo');
    expect([...out.summary.worst[0].reason]).toHaveLength(300);
  });

  it('cleans item summary, assignee and every reason', () => {
    const out = cleanAuditData({}, [{ issueKey: 'FAC-1', summary: 's'.repeat(250), assignee: ' Ana\t', reasons: ['a\nb', 'c'] }]);
    expect([...out.items[0].summary]).toHaveLength(200);
    expect(out.items[0].assignee).toBe('Ana');
    expect(out.items[0].reasons).toEqual(['a b', 'c']);
    expect(out.items[0].issueKey).toBe('FAC-1');
  });

  it('folds other summary strings to one line without a cap', () => {
    const out = cleanAuditData({ note: `${'x'.repeat(400)}\ny` });
    expect(out.summary.note).toBe(`${'x'.repeat(400)} y`);
  });

  it('keeps numbers and booleans', () => {
    const out = cleanAuditData({ judged: 10, stillBrokenRate: 0.2, partial: false });
    expect(out.summary).toEqual({ judged: 10, stillBrokenRate: 0.2, partial: false });
  });

  it('passes a null summary through', () => {
    expect(cleanAuditData(null, [])).toEqual({ summary: null, items: [] });
  });
});
