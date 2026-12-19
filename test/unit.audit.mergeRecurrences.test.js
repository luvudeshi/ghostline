import { describe, it, expect } from 'vitest';
import { mergeRecurrences } from '../src/resolvers/audit.js';

describe('mergeRecurrences', () => {
  it('returns an empty list for no input', () => {
    expect(mergeRecurrences()).toEqual([]);
    expect(mergeRecurrences([], null)).toEqual([]);
  });

  it('keeps the audit recurrences as they are', () => {
    const rec = [{ issueKey: 'OPS-2', of: 'OPS-1', source: 'audit' }];
    expect(mergeRecurrences(rec, [])).toEqual(rec);
  });

  it('adds sweep links marked with source sweep', () => {
    expect(mergeRecurrences([], [{ issueKey: 'OPS-3', of: 'OPS-1', distance: 4 }])).toEqual([
      { issueKey: 'OPS-3', of: 'OPS-1', distance: 4, source: 'sweep' },
    ]);
  });

  it('leaves out distance when the link has none', () => {
    expect(mergeRecurrences([], [{ issueKey: 'OPS-3', of: 'OPS-1', distance: null }])).toEqual([{ issueKey: 'OPS-3', of: 'OPS-1', source: 'sweep' }]);
  });

  it('keeps a distance of 0', () => {
    expect(mergeRecurrences([], [{ issueKey: 'OPS-3', of: 'OPS-1', distance: 0 }])[0].distance).toBe(0);
  });

  it('skips links already in the audit list and duplicate links', () => {
    const rec = [{ issueKey: 'OPS-2', of: 'OPS-1' }];
    const links = [
      { issueKey: 'OPS-2', of: 'OPS-1' },
      { issueKey: 'OPS-4', of: 'OPS-1' },
      { issueKey: 'OPS-4', of: 'OPS-1', distance: 2 },
    ];
    expect(mergeRecurrences(rec, links)).toEqual([{ issueKey: 'OPS-2', of: 'OPS-1' }, { issueKey: 'OPS-4', of: 'OPS-1', source: 'sweep' }]);
  });

  it('treats the same pair in the other direction as a new link', () => {
    expect(mergeRecurrences([{ issueKey: 'A-1', of: 'A-2' }], [{ issueKey: 'A-2', of: 'A-1' }])).toHaveLength(2);
  });

  it('skips links missing a key and null entries', () => {
    expect(mergeRecurrences([], [null, { issueKey: 'OPS-1' }, { of: 'OPS-1' }])).toEqual([]);
  });

  it('does not change the input array', () => {
    const rec = [{ issueKey: 'OPS-2', of: 'OPS-1' }];
    mergeRecurrences(rec, [{ issueKey: 'OPS-3', of: 'OPS-1' }]);
    expect(rec).toHaveLength(1);
  });
});
