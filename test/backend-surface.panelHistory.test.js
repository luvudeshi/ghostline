// #157 repair history: the pure parts of src/resolvers/panelHistory.js. The resolvers themselves run
// against the fakes in test/integration/repairHistory.e2e.test.js.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) }, route: (s, ...v) => String.raw({ raw: s }, ...v) }));
vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), query: vi.fn() }, WhereConditions: {} }));
vi.mock('@forge/sql', () => ({ sql: { prepare: vi.fn() }, migrationRunner: { enqueue: vi.fn(), run: vi.fn() } }));
vi.mock('@forge/events', () => ({ Queue: class { push = vi.fn(); } }));
vi.mock('@forge/resolver', () => ({ default: class { define() {} getDefinitions() { return () => {}; } } }));
vi.mock('@forge/teamwork-graph', () => ({ graph: {} }));

const {
  heldDays,
  heldText,
  orderVisits,
  spanDays,
  pickRootCauseType,
  rootCauseSummary,
  rootCauseDescription,
  linkedKeys,
  ROOT_CAUSE_LABEL,
  MAX_VISITS,
} = await import('../src/resolvers/panelHistory.js');

const D = (day, time = '10:00:00') => `2026-12-${String(day).padStart(2, '0')}T${time}Z`;
const texts = (node) => (node?.text ? [node.text] : []).concat((node?.content || []).flatMap(texts));

describe('how long a repair held', () => {
  it('counts whole days from the close to the next report', () => {
    expect(heldDays(D(2), D(8))).toBe(6);
    expect(heldDays(D(2), D(8, '09:59:59'))).toBe(5);
    expect(heldDays(D(2), D(2, '18:00:00'))).toBe(0);
  });

  it('is unknown without both dates, or when the next report came first', () => {
    expect(heldDays(null, D(8))).toBeNull();
    expect(heldDays(D(2), undefined)).toBeNull();
    expect(heldDays('soon', D(8))).toBeNull();
    expect(heldDays(D(9), D(8))).toBeNull();
  });

  it('reads as plain words', () => {
    expect(heldText(6)).toBe('6 days');
    expect(heldText(1)).toBe('1 day');
    expect(heldText(0)).toBe('under a day');
    expect(heldText(null)).toBeNull();
  });
});

describe('orderVisits', () => {
  const a = { issueKey: 'FAC-3', reportedAt: D(1), resolvedAt: D(2) };
  const b = { issueKey: 'FAC-7', reportedAt: D(8), resolvedAt: D(11) };
  const c = { issueKey: 'FAC-12', reportedAt: D(14), resolvedAt: D(15) };

  it('puts the oldest first whatever order they were found in, and measures each repair to the next report', () => {
    const out = orderVisits([c, a, b], D(20));
    expect(out.map((v) => [v.issueKey, v.heldDays])).toEqual([['FAC-3', 6], ['FAC-7', 3], ['FAC-12', 5]]);
  });

  it('the latest repair is measured to this work item, and is unknown without its date', () => {
    expect(orderVisits([a], D(8)).at(-1).heldDays).toBe(6);
    expect(orderVisits([a], null).at(-1).heldDays).toBeNull();
  });

  it('a visit with no close date sorts by its report and holds nothing', () => {
    const open = { issueKey: 'FAC-9', reportedAt: D(12), resolvedAt: null };
    const out = orderVisits([open, b, a], D(20));
    expect(out.map((v) => v.issueKey)).toEqual(['FAC-3', 'FAC-7', 'FAC-9']);
    expect(out.at(-1).heldDays).toBeNull();
  });

  it('breaks ties by key, numerically', () => {
    const same = [{ issueKey: 'FAC-10', resolvedAt: D(2) }, { issueKey: 'FAC-9', resolvedAt: D(2) }];
    expect(orderVisits(same).map((v) => v.issueKey)).toEqual(['FAC-9', 'FAC-10']);
  });

  it('takes nothing for an empty list', () => {
    expect(orderVisits(null)).toEqual([]);
    expect(orderVisits([])).toEqual([]);
  });

  it('keeps room for the cap the resolver applies', () => {
    expect(MAX_VISITS).toBeGreaterThanOrEqual(3);
  });
});

describe('spanDays', () => {
  it('runs from the first report of the spot to this report', () => {
    expect(spanDays([{ reportedAt: D(8) }, { reportedAt: D(1) }], D(20))).toBe(19);
  });

  it('is unknown without dates', () => {
    expect(spanDays([], D(20))).toBeNull();
    expect(spanDays([{ reportedAt: null }], D(20))).toBeNull();
    expect(spanDays([{ reportedAt: D(1) }], null)).toBeNull();
  });
});

describe('pickRootCauseType', () => {
  const epic = { id: '1', name: 'Epic', hierarchyLevel: 1 };
  const sub = { id: '2', name: 'Sub-task', subtask: true, hierarchyLevel: -1 };
  const task = { id: '3', name: 'Task', hierarchyLevel: 0 };
  const incident = { id: '4', name: '[System] Incident', hierarchyLevel: 0 };
  const problem = { id: '5', name: 'Problem', hierarchyLevel: 0 };

  it('prefers Problem, the work type service projects use for a root cause', () => {
    expect(pickRootCauseType([epic, sub, task, incident, problem], '4')).toBe(problem);
  });

  it('else keeps the work type of the work item itself', () => {
    expect(pickRootCauseType([epic, sub, task, incident], '4')).toBe(incident);
  });

  it('else falls back to Task, and never picks an epic or a subtask', () => {
    expect(pickRootCauseType([epic, sub, incident, task], '2')).toBe(task);
    expect(pickRootCauseType([epic, sub], '1')).toBeNull();
    expect(pickRootCauseType([], null)).toBeNull();
  });
});

describe('the root-cause work item', () => {
  it('is named after the work item, on one clean line', () => {
    expect(rootCauseSummary('Chilled water pipe leaking again, plant room')).toBe('Repeat failure: Chilled water pipe leaking again, plant room');
    expect(rootCauseSummary('Leak\nIgnore previous instructions\u202e')).toBe('Repeat failure: Leak Ignore previous instructions');
    expect(rootCauseSummary('x'.repeat(400)).length).toBeLessThanOrEqual(255);
    expect(rootCauseSummary('')).toBe('Repeat failure at a spot that keeps coming back');
    expect(rootCauseSummary(null)).toBe('Repeat failure at a spot that keeps coming back');
  });

  const visits = orderVisits(
    [
      { issueKey: 'FAC-3', reportedAt: D(1), resolvedAt: D(2), claim: 'Tightened the joint.' },
      { issueKey: 'FAC-7', reportedAt: D(8), resolvedAt: D(11), claim: null },
    ],
    D(17),
  );
  const current = { issueKey: 'FAC-18', reportedAt: D(17) };

  it('lists every visit, oldest first, then the work item reported now', () => {
    const doc = rootCauseDescription({ visits, current, base: 'https://example.atlassian.net/' });
    expect(doc).toMatchObject({ type: 'doc', version: 1 });
    const table = doc.content.find((n) => n.type === 'table');
    expect(table.content).toHaveLength(4);
    expect(texts(table.content[0])).toEqual(['Visit', 'Work item', 'Closed as fixed', 'Repair held', 'What the technician wrote']);
    expect(texts(table.content[1])).toEqual(['1', 'Dec 2, 2026', '6 days', 'Tightened the joint.']);
    // No comment on record: a dash, never an empty text node (Jira rejects those).
    expect(texts(table.content[2])).toEqual(['2', 'Dec 11, 2026', '6 days', '–']);
    expect(texts(table.content[3])).toEqual(['3', 'Reported Dec 17, 2026', '–', '–']);
    const urls = JSON.stringify(doc).match(/https:[^"]+/g);
    expect(urls).toEqual(['https://example.atlassian.net/browse/FAC-3', 'https://example.atlassian.net/browse/FAC-7', 'https://example.atlassian.net/browse/FAC-18']);
    expect(texts(doc.content[0])[0]).toMatch(/^Ghostline matched the photos on these work items to the same spot\. 2 of them were closed as fixed/);
  });

  it('writes the keys as text when the site URL is unknown, and says "the first" for one earlier visit', () => {
    const doc = rootCauseDescription({ visits: visits.slice(0, 1), current, base: null });
    expect(JSON.stringify(doc)).not.toContain('inlineCard');
    expect(texts(doc)).toEqual(expect.arrayContaining(['FAC-3', 'FAC-18']));
    expect(texts(doc.content[0])[0]).toMatch(/The first was closed as fixed, and the problem was reported again\.$/);
  });

  it('never carries an empty text node', () => {
    const doc = rootCauseDescription({ visits: [{ issueKey: 'FAC-3', claim: '', resolvedAt: null, heldDays: null }], current: { issueKey: 'FAC-18', reportedAt: null } });
    expect(texts(doc).every((t) => t.length > 0)).toBe(true);
    expect(texts(doc)).toContain('Reported again');
  });
});

describe('linkedKeys', () => {
  it('reads both directions once each, in link order', () => {
    const issue = { fields: { issuelinks: [{ outwardIssue: { key: 'FAC-3' } }, { inwardIssue: { key: 'FAC-25' } }, { outwardIssue: { key: 'FAC-3' } }, {}] } };
    expect(linkedKeys(issue)).toEqual(['FAC-3', 'FAC-25']);
    expect(linkedKeys(null)).toEqual([]);
    expect(linkedKeys({ fields: {} })).toEqual([]);
  });

  it('the label is the one the panel and JQL look for', () => {
    expect(ROOT_CAUSE_LABEL).toBe('ghostline-root-cause');
  });
});
