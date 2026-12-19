/**
 * #157 part 2: the root-cause work item, end to end (real handlers, fake Forge + Jira + Claude):
 *  - nothing is created without the confirmed flag;
 *  - a confirmed click creates ONE linked, labelled work item as the person who clicked, and the Done
 *    gate lets it close; a second click, a second person or a refused link never makes a second one;
 *  - someone who can't create work items is not offered it and is refused;
 *  - a visit the creator can see but the project can't is linked, not quoted;
 *  - a refusal from Jira (a required field, a missing link type) comes back as a plain sentence.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, gate, drain, state, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, REPORTER, TECH, REVIEWER, DAY } = h;
const { scene } = await import('./fakes/images.js');
const { ROOT_CAUSE_LABEL } = await import('../../src/resolvers/panelRootCause.js');

h.installLifecycle();

const YES = { confirmed: true };
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const texts = (node) => (node?.text ? [node.text] : []).concat((node?.content || []).flatMap(texts));
const cards = (node) => (node?.type === 'inlineCard' ? [node.attrs.url] : []).concat((node?.content || []).flatMap(cards));
const linksOf = (key) => world.jira.links.filter((l) => l.inward === key || l.outward === key).map((l) => (l.inward === key ? l.outward : l.inward));
const tableOf = (key) => world.jira.issue(key).fields.description.content.find((n) => n.type === 'table').content;

/** A work item closed as fixed some days ago, without photos (the chain is written straight onto the properties). */
function closedVisit(projectKey, { summary, reported, closed, comment, recurrenceOf = [] }) {
  const issue = world.jira.createIssue({
    projectKey,
    summary,
    reporter: REPORTER,
    assignee: TECH,
    status: 'done',
    created: ago(reported),
    resolutiondate: ago(closed),
    comments: comment ? [{ author: TECH, text: comment, created: ago(closed) }] : [],
  });
  issue.properties.ghostline = { status: 'pass', confidence: 90, baseline: null, verdict: null, review: null, recurrenceOf };
  return issue;
}
/** A work item reported now that repeats `earlier`. */
function cameBack(projectKey, summary, earlier) {
  const issue = world.jira.createIssue({ projectKey, summary, reporter: REPORTER, assignee: TECH, status: 'todo', created: ago(0) });
  issue.properties.ghostline = { status: 'baselined', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: earlier.map((e, i) => ({ issueKey: e.key, distance: 5 + i })) };
  return issue;
}

describe('#157 the root-cause work item', () => {
  it('through the real pipeline: asked first, created once as the user, exempt from the gate', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('REC', seed);
    world.jira.addCommentAs(first.key, TECH, 'Replaced the cracked panel and sealed the edges.');
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    const created = new Date().toISOString();
    const second = world.jira.createIssue({
      projectKey: 'REC',
      summary: 'Panel cracked again',
      reporter: REPORTER,
      assignee: TECH,
      status: 'todo',
      created,
      attachments: [{ filename: 'IMG_again.jpg', bytes: await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 }), created }],
    });
    await drain();
    expect(state(second.key).recurrenceOf.map((r) => r.issueKey)).toEqual([first.key]);
    expect(await panel('getRootCause', {}, second.key)).toEqual({ rootCause: null, canCreate: true });
    // The pipeline has already linked the repeat to the earlier work item; that link is not a root cause.
    const linksBefore = world.jira.links.length;

    // No confirmation, no work item: an empty call, a false flag and a truthy non-boolean are all refused.
    for (const payload of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 }]) {
      expect((await panel('openRootCause', payload, second.key)).error).toBe('Confirm before a root-cause work item is created.');
    }
    expect(world.jira.issues.size).toBe(2);
    expect(world.jira.links).toHaveLength(linksBefore);

    const opened = await panel('openRootCause', YES, second.key);
    expect(opened).toMatchObject({ created: true, issueType: 'Task', linked: 2 });
    expect(opened.warnings).toBeUndefined();
    const root = world.jira.issue(opened.issueKey);
    expect(root.fields.summary).toBe('Repeat failure: Panel cracked again');
    expect(root.fields.labels.sort()).toEqual(['ghostline-exempt', ROOT_CAUSE_LABEL]);
    expect(root.fields.reporter.accountId).toBe(TECH); // created as the person who clicked, not as the app
    expect(linksOf(opened.issueKey).sort()).toEqual([first.key, second.key].sort());
    // The description hands over the history: a smart link per visit and what the technician wrote.
    expect(cards(root.fields.description)).toEqual([first.key, second.key].map((k) => `https://fake-site.atlassian.net/browse/${k}`));
    expect(texts(root.fields.description)).toContain('"Replaced the cracked panel and sealed the edges."');
    expect(texts(root.fields.description)).toContain('under a day');

    // A second click, or another tab: the same work item, nothing new.
    expect(await panel('openRootCause', YES, second.key)).toEqual({ issueKey: opened.issueKey, created: false });
    // A second person: the same.
    expect(await panel('openRootCause', YES, second.key, REVIEWER)).toEqual({ issueKey: opened.issueKey, created: false });
    expect(world.jira.issues.size).toBe(3);
    const after = await panel('getRootCause', {}, second.key);
    expect(after.rootCause).toMatchObject({ issueKey: opened.issueKey, summary: 'Repeat failure: Panel cracked again', done: false });
    expect(after.canCreate).toBe(false);

    // The root-cause item has no photo: the Done gate must not ask it for one. Nothing was queued for it.
    await drain();
    expect(await gate(opened.issueKey)).toEqual({ result: true });
    expect(state(opened.issueKey)?.status ?? 'none').toBe('none');
    // No lock and no kept key are left behind: the links are the record.
    expect(await world.kvs.get(`lock:rootcause:${second.key}`)).toBeUndefined();
    expect(await world.kvs.get(`rootcause:${second.key}`)).toBeUndefined();
  }, 90000);

  it('only a permitted user may open it, and a visit the project cannot see is linked, not quoted', async () => {
    const a = closedVisit('CHN', { summary: 'Chilled water return dripping', reported: 45, closed: 40, comment: 'Tightened the joint.' });
    const b = closedVisit('CHN', { summary: 'Chilled water return dripping again', reported: 30, closed: 28, comment: 'Fitted a clamp over the joint.', recurrenceOf: [{ issueKey: a.key, distance: 7 }] });
    const c = closedVisit('CHN', { summary: 'Leak at the clamp', reported: 10, closed: 9, comment: 'Re-sealed the clamp in the secure plant room.', recurrenceOf: [{ issueKey: b.key, distance: 5 }] });
    world.jira.restrictIssue(c.key, [REVIEWER]);
    const d = cameBack('CHN', 'Pipe leaking at the clamp again', [c, b]);
    await drain();

    // Someone who can't create work items is not offered the button, and the resolver refuses them.
    world.jira.deny(TECH, 'CREATE_ISSUES', 'CHN');
    expect(await panel('getRootCause', {}, d.key, TECH)).toEqual({ rootCause: null, canCreate: false });
    expect((await panel('openRootCause', YES, d.key, TECH)).error).toBe("You don't have permission to create work items in CHN.");
    expect(world.jira.issues.size).toBe(4);

    // The reviewer sees all three visits and opens it: four links, a five-row table.
    const opened = await panel('openRootCause', YES, d.key, REVIEWER);
    expect(opened).toMatchObject({ created: true, linked: 4 });
    expect(linksOf(opened.issueKey).sort()).toEqual([a.key, b.key, c.key, d.key].sort());
    const rows = tableOf(opened.issueKey);
    expect(rows).toHaveLength(5); // header, three visits, the work item reported now
    expect(texts(rows[2])).toEqual(['2', expect.any(String), '18 days', '"Fitted a clamp over the joint."']);
    // The third visit has an issue security level. The new work item is open to the whole project, so
    // it carries that visit's link and nothing it says.
    expect(texts(rows[3])).toEqual(['3', '–', '–', 'On the work item (restricted)']);
    expect(JSON.stringify(world.jira.issue(opened.issueKey).fields.description)).not.toContain('secure plant room');
    expect(cards(rows[3])).toEqual([`https://fake-site.atlassian.net/browse/${c.key}`]);

    // The technician now sees where the root cause is tracked.
    expect((await panel('getRootCause', {}, d.key, TECH)).rootCause).toMatchObject({ issueKey: opened.issueKey, done: false });
    // If that item is hidden from them, they learn one exists and nothing else; no second one is offered or made.
    world.jira.restrictIssue(opened.issueKey, [REVIEWER]);
    world.jira.denied.get(TECH).delete('CREATE_ISSUES:CHN'); // even with the permission back
    const hidden = await panel('getRootCause', {}, d.key, TECH);
    expect(hidden).toEqual({ rootCause: { hidden: true }, canCreate: false });
    expect(JSON.stringify(hidden)).not.toContain(opened.issueKey);
    await drain();
  }, 60000);

  it('a project without Labels on its create screen: created without them, then labelled by the app', async () => {
    world.jira.addProject('NOLB', 'No labels on create', { labelsOnCreateScreen: false });
    const a = closedVisit('NOLB', { summary: 'Loose handrail on stair 2', reported: 20, closed: 18, comment: 'Tightened the bracket bolts.' });
    const d = cameBack('NOLB', 'Handrail loose again', [a]);
    await drain();

    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 2 });
    expect(opened.warnings).toBeUndefined();
    expect(world.jira.issue(opened.issueKey).fields.labels.sort()).toEqual(['ghostline-exempt', ROOT_CAUSE_LABEL]);
    // Found again through the link and the label, so a second click makes nothing new.
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    await drain();
  }, 60000);

  it('Jira refuses the create (a required field): a plain sentence, nothing created, and a retry is possible', async () => {
    world.jira.addProject('REQ', 'Team is required', { requiredOnCreate: ['customfield_10050'] });
    const a = closedVisit('REQ', { summary: 'Door closer leaking oil', reported: 12, closed: 11, comment: 'Topped up and adjusted the closer.' });
    const d = cameBack('REQ', 'Door closer leaking again', [a]);
    await drain();

    const refused = await panel('openRootCause', YES, d.key);
    expect(refused.error).toBe('Jira did not create the work item: customfield_10050 is required.');
    expect(world.jira.issues.size).toBe(2);
    expect(world.jira.links).toHaveLength(0);
    // The lock is released, so the next attempt is not told to wait; it is still offered.
    expect(await world.kvs.get(`lock:rootcause:${d.key}`)).toBeUndefined();
    expect(await panel('getRootCause', {}, d.key)).toEqual({ rootCause: null, canCreate: true });
    expect((await panel('openRootCause', YES, d.key)).error).toBe('Jira did not create the work item: customfield_10050 is required.');
  }, 60000);

  it('a site without the "Relates" link type: created with a warning, and still only once', async () => {
    world.jira.linkTypes = ['Blocks', 'Duplicate'];
    const a = closedVisit('LNK', { summary: 'Roof drain blocked', reported: 30, closed: 29, comment: 'Cleared the drain.' });
    const d = cameBack('LNK', 'Roof drain blocked again', [a]);
    await drain();

    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 0, warnings: ['links'] });
    expect(world.jira.links).toHaveLength(0);
    // No link to find it by: the key was kept, so a second click and the panel both find the same item.
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    expect((await panel('getRootCause', {}, d.key)).rootCause).toMatchObject({ issueKey: opened.issueKey });
    expect(world.jira.issues.size).toBe(3);
    await drain();
  }, 60000);

  it('a work item that repeats nothing is offered nothing', async () => {
    const seed = SAFE_SEEDS[3];
    const issue = await baselinedIssue('ONE', seed);
    expect(await panel('getRootCause', {}, issue.key)).toEqual({ rootCause: null, canCreate: false });
    expect((await panel('openRootCause', YES, issue.key)).error).toBe('No earlier repair of this spot is recorded on this work item.');
    expect(world.jira.issues.size).toBe(1);
  }, 60000);
});
