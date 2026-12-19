/**
 * #157 Repair history and the root-cause work item, end to end (real handlers, fake Forge + Jira + Claude):
 *  - a work item that came back lists every earlier visit to the spot, oldest first, with what the
 *    technician wrote and how long the repair held;
 *  - earlier work items the user can't browse are counted, never shown;
 *  - "Open a root-cause work item" creates one linked, labelled item, once, and the Done gate lets it close;
 *  - nothing is offered to someone who can't create work items, or on a work item that repeats nothing.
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
const { ROOT_CAUSE_LABEL } = await import('../../src/resolvers/panelHistory.js');

h.installLifecycle();

const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const texts = (node) => (node?.text ? [node.text] : []).concat((node?.content || []).flatMap(texts));
const cards = (node) => (node?.type === 'inlineCard' ? [node.attrs.url] : []).concat((node?.content || []).flatMap(cards));
const linksOf = (key) => world.jira.links.filter((l) => l.inward === key || l.outward === key).map((l) => (l.inward === key ? l.outward : l.inward));

/** A work item closed as fixed some days ago, without photos (the chain is written straight onto the properties). */
function closedVisit(projectKey, { summary, reported, closed, comment, recurrenceOf = [], verdictComment = null }) {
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
  issue.properties.ghostline = {
    status: 'pass',
    confidence: 90,
    baseline: null,
    verdict: verdictComment ? { verdict: 'pass', resolutionComment: verdictComment } : null,
    review: null,
    recurrenceOf,
  };
  return issue;
}

describe('#157 repair history of a spot that came back', () => {
  it('through the real pipeline: one earlier visit, then one root-cause work item, created once', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('REC', seed);
    world.jira.addCommentAs(first.key, TECH, 'Replaced the cracked panel and sealed the edges.');
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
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

    const before = await panel('getRepairHistory', {}, second.key);
    expect(before.error).toBeUndefined();
    expect(before.visits).toHaveLength(1);
    expect(before.visits[0]).toMatchObject({
      issueKey: first.key,
      assignee: 'Tom Technician',
      verdictStatus: 'pass',
      claim: 'Replaced the cracked panel and sealed the edges.',
      heldDays: 0,
    });
    expect(before).toMatchObject({ hiddenCount: 0, truncated: false, rootCause: null, canEscalate: true, current: { issueKey: second.key, reportedAt: created } });

    const opened = await panel('openRootCause', {}, second.key);
    expect(opened).toMatchObject({ created: true, issueType: 'Task', linked: 2 });
    expect(opened.warnings).toBeUndefined();
    const root = world.jira.issue(opened.issueKey);
    expect(root.fields.summary).toBe('Repeat failure: Panel cracked again');
    expect(root.fields.labels.sort()).toEqual(['ghostline-exempt', ROOT_CAUSE_LABEL]);
    expect(root.fields.reporter.accountId).toBe(TECH); // created as the person who clicked
    expect(linksOf(opened.issueKey).sort()).toEqual([first.key, second.key].sort());
    // The description hands over the history: a smart link per visit and what the technician wrote.
    expect(cards(root.fields.description)).toEqual([first.key, second.key].map((k) => `https://fake-site.atlassian.net/browse/${k}`));
    expect(texts(root.fields.description)).toContain('Replaced the cracked panel and sealed the edges.');
    expect(texts(root.fields.description)).toContain('under a day');

    // A second click, or another tab: the same work item, nothing new.
    const again = await panel('openRootCause', {}, second.key);
    expect(again).toEqual({ issueKey: opened.issueKey, created: false });
    expect(world.jira.issues.size).toBe(3);
    const after = await panel('getRepairHistory', {}, second.key);
    expect(after.rootCause).toMatchObject({ issueKey: opened.issueKey, summary: 'Repeat failure: Panel cracked again', done: false });
    expect(after.canEscalate).toBe(false);

    // The root-cause item has no photo: the Done gate must not ask it for one. Nothing was queued for it.
    await drain();
    expect(await gate(opened.issueKey)).toEqual({ result: true });
    expect(state(opened.issueKey)?.status ?? 'none').toBe('none');
    // No lock is left behind.
    expect(await world.kvs.get(`lock:rootcause:${second.key}`)).toBeUndefined();
  }, 90000);

  it('walks the chain, hides what the user cannot browse, and only lets a permitted user open the item', async () => {
    const a = closedVisit('CHN', { summary: 'Chilled water return dripping', reported: 45, closed: 40, comment: 'Tightened the joint.' });
    const b = closedVisit('CHN', {
      summary: 'Chilled water return dripping again',
      reported: 30,
      closed: 28,
      comment: 'ok',
      verdictComment: 'Fitted a clamp over the joint.',
      recurrenceOf: [{ issueKey: a.key, distance: 7 }],
    });
    const c = closedVisit('CHN', { summary: 'Leak at the clamp', reported: 10, closed: 9, comment: 'Re-sealed the clamp.', recurrenceOf: [{ issueKey: b.key, distance: 5 }] });
    world.jira.restrictIssue(c.key, [REVIEWER]);
    const d = world.jira.createIssue({ projectKey: 'CHN', summary: 'Pipe leaking at the clamp again', reporter: REPORTER, assignee: TECH, status: 'todo', created: ago(0) });
    d.properties.ghostline = { status: 'baselined', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [{ issueKey: c.key, distance: 5 }, { issueKey: b.key, distance: 9 }] };
    await drain();

    // The technician can't browse the third visit: it is counted, and the two they can see are listed oldest first.
    const tech = await panel('getRepairHistory', {}, d.key, TECH);
    expect(tech.visits.map((v) => v.issueKey)).toEqual([a.key, b.key]);
    expect(tech.hiddenCount).toBe(1);
    expect(JSON.stringify(tech)).not.toContain(c.key);
    expect(JSON.stringify(tech)).not.toContain('Re-sealed the clamp');
    expect(tech.visits[0]).toMatchObject({ claim: 'Tightened the joint.', heldDays: 10 });
    // The stored claim (the comment Ghostline checked) wins over a later comment.
    expect(tech.visits[1].claim).toBe('Fitted a clamp over the joint.');
    expect(tech.spanDays).toBe(45);

    // A reviewer sees all three, each with the days until the next report.
    const rev = await panel('getRepairHistory', {}, d.key, REVIEWER);
    expect(rev.visits.map((v) => [v.issueKey, v.heldDays])).toEqual([[a.key, 10], [b.key, 18], [c.key, 9]]);
    expect(rev.hiddenCount).toBe(0);

    // Someone who can't create work items is not offered the button, and the resolver refuses them.
    world.jira.deny(TECH, 'CREATE_ISSUES', 'CHN');
    expect((await panel('getRepairHistory', {}, d.key, TECH)).canEscalate).toBe(false);
    expect((await panel('openRootCause', {}, d.key, TECH)).error).toBe("You don't have permission to create work items in CHN.");
    expect(world.jira.issues.size).toBe(4);

    const opened = await panel('openRootCause', {}, d.key, REVIEWER);
    expect(opened).toMatchObject({ created: true, linked: 4 });
    expect(linksOf(opened.issueKey).sort()).toEqual([a.key, b.key, c.key, d.key].sort());
    const root = world.jira.issue(opened.issueKey);
    const rows = root.fields.description.content.find((n) => n.type === 'table').content;
    expect(rows).toHaveLength(5); // header, three visits, the work item reported now
    expect(texts(rows[2])).toEqual(expect.arrayContaining(['2', '18 days', 'Fitted a clamp over the joint.']));

    // The technician now sees where the root cause is tracked.
    const tracked = await panel('getRepairHistory', {}, d.key, TECH);
    expect(tracked.rootCause).toMatchObject({ issueKey: opened.issueKey, done: false });
    // If that item is hidden from them, they learn one exists and nothing else; no second one is offered.
    world.jira.restrictIssue(opened.issueKey, [REVIEWER]);
    const hidden = await panel('getRepairHistory', {}, d.key, TECH);
    expect(hidden.rootCause).toEqual({ hidden: true });
    expect(hidden.canEscalate).toBe(false);
    await drain();
  }, 60000);

  it('a project without Labels on its create screen: created without them, then labelled by the app', async () => {
    world.jira.addProject('NOLB', 'No labels on create', { labelsOnCreateScreen: false });
    const a = closedVisit('NOLB', { summary: 'Loose handrail on stair 2', reported: 20, closed: 18, comment: 'Tightened the bracket bolts.' });
    const d = world.jira.createIssue({ projectKey: 'NOLB', summary: 'Handrail loose again', reporter: REPORTER, assignee: TECH, status: 'todo', created: ago(0) });
    d.properties.ghostline = { status: 'baselined', confidence: null, baseline: null, verdict: null, review: null, recurrenceOf: [{ issueKey: a.key, distance: 6 }] };
    await drain();

    const opened = await panel('openRootCause', {}, d.key);
    expect(opened).toMatchObject({ created: true, linked: 2 });
    expect(opened.warnings).toBeUndefined();
    expect(world.jira.issue(opened.issueKey).fields.labels.sort()).toEqual(['ghostline-exempt', ROOT_CAUSE_LABEL]);
    // Found again through the label, so a second click makes nothing new.
    expect(await panel('openRootCause', {}, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    await drain();
  }, 60000);

  it('a work item that repeats nothing has no history and no root-cause item', async () => {
    const seed = SAFE_SEEDS[3];
    const issue = await baselinedIssue('ONE', seed);
    expect(await panel('getRepairHistory', {}, issue.key)).toMatchObject({ visits: [], hiddenCount: 0, rootCause: null, canEscalate: false });
    expect((await panel('openRootCause', {}, issue.key)).error).toBe('No earlier repair of this spot is recorded on this work item.');
    expect(world.jira.issues.size).toBe(1);
  }, 60000);
});
