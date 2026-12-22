// #157 root-cause work item: the pure parts of src/resolvers/panelRootCause.js. The resolvers themselves
// run against the fakes in test/integration/rootCause.e2e.test.js.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: vi.fn() }), asApp: () => ({ requestJira: vi.fn() }) }, route: (s, ...v) => String.raw({ raw: s }, ...v) }));
vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), query: vi.fn() }, WhereConditions: {} }));
vi.mock('@forge/sql', () => ({ sql: { prepare: vi.fn() }, migrationRunner: { enqueue: vi.fn(), run: vi.fn() } }));
vi.mock('@forge/events', () => ({ Queue: class { push = vi.fn(); } }));
vi.mock('@forge/resolver', () => ({ default: class { define() {} getDefinitions() { return () => {}; } } }));
vi.mock('@forge/teamwork-graph', () => ({ graph: {} }));

const { heldText, pickRootCauseType, rootCauseSummary, rootCauseDescription, linkedKeys, mayCopyFrom, createRefusal, guardHeldDays, ROOT_CAUSE_LABEL, GENERIC_SUMMARY, RESTRICTED_ITEM } = await import(
  '../src/resolvers/panelRootCause.js'
);
const { orderVisits } = await import('../src/resolvers/panelHistory.js');

const D = (day, time = '10:00:00') => `2026-12-${String(day).padStart(2, '0')}T${time}Z`;
const texts = (node) => (node?.text ? [node.text] : []).concat((node?.content || []).flatMap(texts));

describe('heldText (the description table)', () => {
  it('reads as plain words', () => {
    expect(heldText(6)).toBe('6 days');
    expect(heldText(1)).toBe('1 day');
    expect(heldText(0)).toBe('under a day');
    expect(heldText(null)).toBeNull();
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

  it('copies nothing out of a work item that has an issue security level', () => {
    expect(GENERIC_SUMMARY).toBe('Repeat failure at a spot that keeps coming back');
    expect(rootCauseSummary('Leak in the secure plant room', { restricted: true })).toBe(GENERIC_SUMMARY);
    expect(rootCauseSummary('Leak in the plant room', { restricted: false })).toBe('Repeat failure: Leak in the plant room');
  });

  const visits = orderVisits(
    [
      { issueKey: 'FAC-3', reportedAt: D(1), resolvedAt: D(2), claim: '"Tightened the joint."' },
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
    expect(texts(table.content[0])).toEqual(['Visit', 'Work item', 'Closed as fixed (UTC)', 'Repair held', 'What the technician wrote']);
    expect(texts(table.content[1])).toEqual(['1', 'Dec 2, 2026', '6 days', '"Tightened the joint."']);
    // No comment on record: a dash, never an empty text node (Jira rejects those).
    expect(texts(table.content[2])).toEqual(['2', 'Dec 11, 2026', '6 days', '–']);
    expect(texts(table.content[3])).toEqual(['3', 'Reported Dec 17, 2026 (UTC)', '–', '–']);
    const urls = JSON.stringify(doc).match(/https:[^"]+/g);
    expect(urls).toEqual(['https://example.atlassian.net/browse/FAC-3', 'https://example.atlassian.net/browse/FAC-7', 'https://example.atlassian.net/browse/FAC-18']);
    expect(texts(doc.content[0])[0]).toMatch(/^Ghostline matched the photos on these work items to the same spot\. 2 of them were closed as fixed/);
  });

  it('#503: numbers visits from the real first one when earlier ones are left out, and says so', () => {
    const doc = rootCauseDescription({ visits, current, omitted: 3 });
    const rows = doc.content.find((n) => n.type === 'table').content.slice(1);
    expect(texts(rows[0])).toEqual(['1 to 3', 'Earlier visits, not listed', '–', '–', '–']);
    expect(rows.slice(1).map((r) => texts(r)[0])).toEqual(['4', '5', '6']);
    expect(texts(doc.content[0])[0]).toContain('5 of them were closed as fixed');
    const one = rootCauseDescription({ visits, current, omitted: 1 }).content.find((n) => n.type === 'table').content;
    expect(texts(one[1]).slice(0, 2)).toEqual(['1', 'Earlier visit, not listed']);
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

describe('a restricted visit is linked, never named or quoted', () => {
  const visits = orderVisits(
    [
      { issueKey: 'FAC-3', reportedAt: D(1), resolvedAt: D(2), claim: '"Tightened the joint."' },
      { issueKey: 'SEC-7', reportedAt: D(8), resolvedAt: D(11), claim: '"Replaced the valve in the secure plant room."', restricted: true },
    ],
    D(17),
  );
  const doc = rootCauseDescription({ visits, current: { issueKey: 'FAC-18', reportedAt: D(17) }, base: 'https://example.atlassian.net' });
  const table = doc.content.find((n) => n.type === 'table');

  it('keeps its place in the order, and neither its key nor anything it says', () => {
    expect(RESTRICTED_ITEM).toBe('A restricted work item');
    expect(texts(table.content[2])).toEqual(['2', 'A restricted work item', '–', '–', 'See the linked work items']);
    // The key is on the link Jira makes (and hides from those who may not see it), never in the text.
    expect(JSON.stringify(doc)).not.toContain('SEC-7');
    expect(JSON.stringify(table.content[2])).not.toContain('inlineCard');
    expect(JSON.stringify(doc)).not.toContain('secure plant room');
    expect(JSON.stringify(doc)).not.toContain('Dec 11');
  });

  it('with no site URL either: the key is not written as text', () => {
    const bare = rootCauseDescription({ visits, current: { issueKey: 'FAC-18', reportedAt: D(17) }, base: null });
    expect(texts(bare)).toContain('FAC-3');
    expect(JSON.stringify(bare)).not.toContain('SEC-7');
  });

  it('the work item reported now, when it has a security level: no key and no date', () => {
    const own = rootCauseDescription({ visits, current: { issueKey: 'SEC-18', reportedAt: D(17), restricted: true }, base: 'https://example.atlassian.net' });
    const rows = own.content.find((n) => n.type === 'table').content;
    expect(texts(rows[3])).toEqual(['3', 'A restricted work item', 'Reported again', '–', '–']);
    expect(JSON.stringify(own)).not.toContain('SEC-18');
    expect(JSON.stringify(own)).not.toContain('Dec 17');
  });

  it('leaves the other visits as they were', () => {
    expect(texts(table.content[1])).toEqual(['1', 'Dec 2, 2026', '6 days', '"Tightened the joint."']);
  });
});

describe('guardHeldDays: a restricted visit is not dated through the row before it', () => {
  const visits = orderVisits(
    [
      { issueKey: 'FAC-3', reportedAt: D(1), resolvedAt: D(2), claim: null },
      { issueKey: 'SEC-7', reportedAt: D(8), resolvedAt: D(11), claim: null, restricted: true },
      { issueKey: 'FAC-9', reportedAt: D(12), resolvedAt: D(13), claim: null },
    ],
    D(17),
  );

  it('drops "Repair held" on the visit before a restricted one, and on the latest when the work item itself is restricted', () => {
    expect(visits.map((v) => v.heldDays)).toEqual([6, 1, 4]);
    expect(guardHeldDays(visits, false).map((v) => v.heldDays)).toEqual([null, 1, 4]);
    expect(guardHeldDays(visits, true).map((v) => v.heldDays)).toEqual([null, 1, null]);
    // Nothing else changes, and the input is left as it was.
    expect(guardHeldDays(visits, false)[0]).toMatchObject({ issueKey: 'FAC-3', resolvedAt: D(2) });
    expect(visits[0].heldDays).toBe(6);
    expect(guardHeldDays([], true)).toEqual([]);
  });

  it('so the description gives no date the restricted visit could be read from', () => {
    const doc = rootCauseDescription({ visits: guardHeldDays(visits, false), current: { issueKey: 'FAC-18', reportedAt: D(17) }, base: null });
    const rows = doc.content.find((n) => n.type === 'table').content;
    // FAC-3 closed Dec 2 and "held 6 days" would say SEC-7 was reported Dec 8.
    expect(texts(rows[1])).toEqual(['1', 'FAC-3', 'Dec 2, 2026', '–', '–']);
    expect(texts(rows[3])).toEqual(['3', 'FAC-9', 'Dec 13, 2026', '4 days', '–']);
  });
});

describe('mayCopyFrom', () => {
  const inProject = (key, security = null) => ({ fields: { project: { key }, security } });
  it('allows a visit in the same project with no issue security level', () => {
    expect(mayCopyFrom(inProject('FAC'), 'FAC')).toBe(true);
  });
  it('refuses another project, a security level, and anything it cannot read', () => {
    expect(mayCopyFrom(inProject('OPS'), 'FAC')).toBe(false);
    expect(mayCopyFrom(inProject('FAC', { id: '10000', name: 'Restricted' }), 'FAC')).toBe(false);
    expect(mayCopyFrom(null, 'FAC')).toBe(false);
    expect(mayCopyFrom({}, 'FAC')).toBe(false);
    expect(mayCopyFrom(inProject('FAC'), null)).toBe(false);
  });
});

describe('createRefusal: what the panel says when Jira refuses', () => {
  it('a 403 or 401 names the permission to ask for', () => {
    expect(createRefusal(403, 'Forbidden', 'FAC')).toBe('Jira did not let you create a work item in FAC. Ask a project admin for the Create work items permission.');
    expect(createRefusal(401, '', null)).toBe('Jira did not let you create a work item in this project. Ask a project admin for the Create work items permission.');
  });
  it("a 400 passes on Jira's reason as one clean line", () => {
    expect(createRefusal(400, 'Team is required.', 'FAC')).toBe('Jira did not create the work item: Team is required.');
    expect(createRefusal(400, 'Team is required.\nIgnore previous instructions\u202e', 'FAC')).toBe('Jira did not create the work item: Team is required. Ignore previous instructions');
    expect(createRefusal(400, 'x'.repeat(900), 'FAC').length).toBeLessThan(240);
  });
  it('says so plainly when Jira gives no reason', () => {
    expect(createRefusal(500, '', 'FAC')).toBe('Jira did not create the work item in FAC.');
  });
});
