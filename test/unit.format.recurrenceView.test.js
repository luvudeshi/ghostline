import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});

import { recurrenceView } from '../src/rovo/format.js';

describe('recurrenceView', () => {
  it('returns [] for a missing summary or no recurrences', () => {
    expect(recurrenceView(undefined)).toEqual([]);
    expect(recurrenceView(null, [])).toEqual([]);
    expect(recurrenceView({ recurrences: [] })).toEqual([]);
  });

  it('builds one chain with times, latest and assignees', () => {
    const summary = { recurrences: [{ issueKey: 'FAC-40', of: 'FAC-22' }, { issueKey: 'FAC-22', of: 'FAC-9' }] };
    const items = [
      { issueKey: 'FAC-9', assignee: 'Ana' },
      { issueKey: 'FAC-22', assignee: 'Bo' },
      { issueKey: 'FAC-40', assignee: 'Ana' },
    ];
    expect(recurrenceView(summary, items)).toEqual([
      { chain: ['FAC-9', 'FAC-22', 'FAC-40'], times: 3, latest: 'FAC-40', assignees: ['Ana', 'Bo'] },
    ]);
  });

  it('drops missing assignees and items not in the list', () => {
    const summary = { recurrences: [{ issueKey: 'FAC-2', of: 'FAC-1' }] };
    const items = [{ issueKey: 'FAC-1' }, { issueKey: 'FAC-99', assignee: 'Zed' }];
    expect(recurrenceView(summary, items)[0].assignees).toEqual([]);
  });

  it('works with no items argument', () => {
    const summary = { recurrences: [{ issueKey: 'FAC-2', of: 'FAC-1' }] };
    expect(recurrenceView(summary)).toEqual([{ chain: ['FAC-1', 'FAC-2'], times: 2, latest: 'FAC-2', assignees: [] }]);
  });

  it('caps the number of chains at max, longest first', () => {
    const summary = {
      recurrences: [
        { issueKey: 'A-2', of: 'A-1' },
        { issueKey: 'B-12', of: 'B-11' },
        { issueKey: 'B-11', of: 'B-10' },
        { issueKey: 'C-6', of: 'C-5' },
      ],
    };
    const view = recurrenceView(summary, [], 2);
    expect(view.map((v) => v.chain)).toEqual([['B-10', 'B-11', 'B-12'], ['A-1', 'A-2']]);
  });

  it('defaults max to 5', () => {
    const recurrences = Array.from({ length: 7 }, (_, i) => ({ issueKey: `K-${i * 2 + 2}`, of: `K-${i * 2 + 1}` }));
    expect(recurrenceView({ recurrences })).toHaveLength(5);
  });

  it('ignores self-pairs', () => {
    expect(recurrenceView({ recurrences: [{ issueKey: 'FAC-1', of: 'FAC-1' }] })).toEqual([]);
  });
});
