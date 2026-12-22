/**
 * #157 part 2: the root-cause work item, end to end (real handlers, fake Forge + Jira + Claude):
 *  - nothing is created without the confirmed flag;
 *  - a confirmed click creates ONE linked, labelled work item as the person who clicked, and the Done
 *    gate lets it close; a second click, a second person, a second tab racing the first or a refused
 *    link never makes a second one;
 *  - the links are made as the person who clicked too: without Link issues nothing is linked for them;
 *  - someone who can't create work items is not offered it and is refused;
 *  - a visit the creator can see but the project can't is linked, never named or quoted, and neither is
 *    the work item itself when it has an issue security level;
 *  - a refusal from Jira (a required field, a missing link type) comes back as a plain sentence;
 *  - a later repeat of the spot finds the root-cause item linked to an earlier visit, and offers no second one;
 *  - a root-cause item Jira would not label is still found again (its key is kept);
 *  - no "Repair held" is written that would date a restricted visit.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, gate, drain, state, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, REPORTER, TECH, REVIEWER, DAY } = h;
const { scene } = await import('./fakes/images.js');
const { ROOT_CAUSE_LABEL, GENERIC_SUMMARY, CREATE_LOCK_MS, takeCreateLock } = await import('../../src/resolvers/panelRootCause.js');

h.installLifecycle();

const YES = { confirmed: true };
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const texts = (node) => (node?.text ? [node.text] : []).concat((node?.content || []).flatMap(texts));
const cards = (node) => (node?.type === 'inlineCard' ? [node.attrs.url] : []).concat((node?.content || []).flatMap(cards));
const linksOf = (key) => world.jira.links.filter((l) => l.inward === key || l.outward === key).map((l) => (l.inward === key ? l.outward : l.inward));
const tableOf = (key) => world.jira.issue(key).fields.description.content.find((n) => n.type === 'table').content;
const rootCauses = () => [...world.jira.issues.values()].filter((i) => (i.fields.labels || []).includes(ROOT_CAUSE_LABEL));
/** The link requests made since `from` (an index into the fake's request log). */
const linkRequests = (from) => world.jira.requests.slice(from).filter((r) => r.method === 'POST' && r.path.startsWith('/rest/api/3/issueLink'));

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

    const before = world.jira.requests.length;
    const opened = await panel('openRootCause', YES, second.key);
    expect(opened).toMatchObject({ created: true, issueType: 'Task', linked: 2 });
    expect(opened.warnings).toBeUndefined();
    const root = world.jira.issue(opened.issueKey);
    expect(root.fields.summary).toBe('Repeat failure: Panel cracked again');
    expect(root.fields.labels.sort()).toEqual(['ghostline-exempt', ROOT_CAUSE_LABEL]);
    expect(root.fields.reporter.accountId).toBe(TECH); // created as the person who clicked, not as the app
    // The app's grant is written once the label is on, under the app's own account (#490).
    expect(await world.kvs.get(`exemptgrant:${root.id}`)).toMatchObject({ appAccountId: 'ghostline-app-account', at: expect.any(String) });
    expect(linksOf(opened.issueKey).sort()).toEqual([first.key, second.key].sort());
    // Linked as the person who clicked as well: Jira's Link issues permission is theirs to pass, not the app's.
    expect(linkRequests(before).map((r) => [r.principal, r.accountId])).toEqual([['user', TECH], ['user', TECH]]);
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
  }, scaled(90000));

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
    // The repair before the restricted visit: its close date plus "held 18 days" would date the
    // restricted one, so how long it held is left out.
    expect(texts(rows[2])).toEqual(['2', expect.any(String), '–', '"Fitted a clamp over the joint."']);
    expect(texts(rows[1])).toEqual(['1', expect.any(String), '10 days', '"Tightened the joint."']);
    // The third visit has an issue security level. The new work item is open to the whole project, so
    // its text carries neither that visit's key nor anything it says: the key is on the link, which
    // Jira shows only to those allowed to see the work item.
    expect(texts(rows[3])).toEqual(['3', 'A restricted work item', '–', '–', 'See the linked work items']);
    expect(cards(rows[3])).toEqual([]);
    const written = JSON.stringify(world.jira.issue(opened.issueKey).fields.description);
    expect(written).not.toContain('secure plant room');
    expect(written).not.toContain(c.key);
    expect(written).toContain(b.key);

    // The technician now sees where the root cause is tracked.
    expect((await panel('getRootCause', {}, d.key, TECH)).rootCause).toMatchObject({ issueKey: opened.issueKey, done: false });
    // If that item is hidden from them, they learn one exists and nothing else; no second one is offered or made.
    world.jira.restrictIssue(opened.issueKey, [REVIEWER]);
    world.jira.denied.get(TECH).delete('CREATE_ISSUES:CHN'); // even with the permission back
    const hidden = await panel('getRootCause', {}, d.key, TECH);
    expect(hidden).toEqual({ rootCause: { hidden: true }, canCreate: false });
    expect(JSON.stringify(hidden)).not.toContain(opened.issueKey);
    await drain();
  }, scaled(60000));

  it('two tabs at once: the one that looked before the other linked still makes no second work item', async () => {
    const a = closedVisit('RACE', { summary: 'Sump pump tripping', reported: 20, closed: 19, comment: 'Reset the float switch.' });
    const d = cameBack('RACE', 'Sump pump tripping again', [a]);
    await drain();

    // Tab two has looked (nothing linked yet) and is about to take the lock. Hold it there.
    const lock = `lock:rootcause:${d.key}`;
    const realGet = world.kvs.get.bind(world.kvs);
    let atLock;
    let release;
    const reached = new Promise((r) => (atLock = r));
    const held = new Promise((r) => (release = r));
    let paused = false;
    const spy = vi.spyOn(world.kvs, 'get').mockImplementation(async (key) => {
      if (!paused && key === lock) {
        paused = true;
        atLock();
        await held;
      }
      return realGet(key);
    });
    try {
      const tabTwo = panel('openRootCause', YES, d.key);
      await reached;
      expect(rootCauses()).toHaveLength(0);
      // Tab one runs from start to finish: creates, links, and lets go of the lock.
      const tabOne = await panel('openRootCause', YES, d.key);
      expect(tabOne).toMatchObject({ created: true, linked: 2 });
      expect(await realGet(lock)).toBeUndefined();
      // Tab two now gets the lock. It looks again before it creates, and hands back tab one's item.
      release();
      expect(await tabTwo).toEqual({ issueKey: tabOne.issueKey, created: false });
      expect(rootCauses().map((i) => i.key)).toEqual([tabOne.issueKey]);
      expect(world.jira.issues.size).toBe(3);
      expect(await realGet(lock)).toBeUndefined();
    } finally {
      release();
      spy.mockRestore();
    }
    await drain();
  }, scaled(60000));

  it('a lock left by a crashed run, then two clicks at once: exactly one work item, and the lock is never deleted for being old', async () => {
    const a = closedVisit('STL', { summary: 'Boiler pressure dropping', reported: 20, closed: 19, comment: 'Re-pressurised the boiler.' });
    const d = cameBack('STL', 'Boiler pressure dropping again', [a]);
    await drain();

    // A run that crashed two minutes ago left its lock. Its TTL has run out, but KVS has not purged it
    // yet: it is still read back, and FAIL_IF_EXISTS still sees it.
    const lock = `lock:rootcause:${d.key}`;
    const ago = (ms) => new Date(Date.now() - ms).toISOString();
    await world.kvs.set(lock, { token: 'crashed-run', at: ago(2 * 60 * 1000), until: ago(60 * 1000) });

    // Both clicks read the stale lock before either one writes; the second then waits until the first
    // has written the lock (the order that made two items before: A replaces the stale lock, then B,
    // still holding its stale read, deletes A's fresh lock and writes its own).
    const realGet = world.kvs.get.bind(world.kvs);
    const realSet = world.kvs.set.bind(world.kvs);
    let arrived = 0;
    let bothRead;
    let firstWrote;
    const barrier = new Promise((r) => (bothRead = r));
    const wrote = new Promise((r) => (firstWrote = r));
    const sets = vi.spyOn(world.kvs, 'set').mockImplementation(async (key, value, options) => {
      try {
        return await realSet(key, value, options);
      } finally {
        if (key === lock) firstWrote();
      }
    });
    // What each delete of the lock removed.
    const realDelete = world.kvs.delete.bind(world.kvs);
    const deleted = [];
    const deletes = vi.spyOn(world.kvs, 'delete').mockImplementation(async (key) => {
      if (key === lock) deleted.push((await realGet(key))?.token ?? null);
      return realDelete(key);
    });
    const spy = vi.spyOn(world.kvs, 'get').mockImplementation(async (key) => {
      if (key === lock && arrived < 2) {
        const value = await realGet(key);
        const n = ++arrived;
        if (n === 2) bothRead();
        await barrier;
        if (n === 2) await Promise.race([wrote, new Promise((r) => setTimeout(r, scaled(2000)))]);
        return value;
      }
      return realGet(key);
    });
    let results;
    try {
      results = await Promise.all([panel('openRootCause', YES, d.key), panel('openRootCause', YES, d.key)]);
    } finally {
      bothRead();
      firstWrote();
      spy.mockRestore();
      sets.mockRestore();
    }
    expect(arrived).toBe(2);
    expect(rootCauses()).toHaveLength(1);
    const made = results.filter((r) => r.created === true);
    expect(made).toHaveLength(1);
    expect(made[0].issueKey).toBe(rootCauses()[0].key);
    const other = results.find((r) => r !== made[0]);
    if (other.error) expect(other.error).toBe('A root-cause work item is already being opened for this spot. Try again in a moment.');
    else expect(other).toEqual({ issueKey: made[0].issueKey, created: false });
    // The crashed run's lock was replaced by one swap, never deleted for being old, and any lock left
    // behind carries a TTL so it expires on its own.
    expect(deleted).not.toContain('crashed-run');
    expect(deleted.length).toBeLessThanOrEqual(1);
    deletes.mockRestore();
    const left = await world.kvs.get(lock);
    if (left) {
      expect(left.token).not.toBe('crashed-run');
      expect(world.kvs.ttls.get(lock)).toEqual({ value: CREATE_LOCK_MS / 1000, unit: 'SECONDS' });
    }
    // A third click gets the item back.
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: made[0].issueKey, created: false });
    expect(rootCauses()).toHaveLength(1);
    await drain();
  }, scaled(60000));

  it('a run that outlives its lock does not delete the lock a newer run took over', async () => {
    const a = closedVisit('SLW', { summary: 'Fire door not latching', reported: 20, closed: 19, comment: 'Adjusted the closer.' });
    const d = cameBack('SLW', 'Fire door not latching again', [a]);
    await drain();

    // Hold the slow run just before it lets go of its lock (its second read of the lock).
    const lock = `lock:rootcause:${d.key}`;
    const realGet = world.kvs.get.bind(world.kvs);
    let reads = 0;
    let atRelease;
    let resume;
    const reached = new Promise((r) => (atRelease = r));
    const held = new Promise((r) => (resume = r));
    const spy = vi.spyOn(world.kvs, 'get').mockImplementation(async (key) => {
      if (key === lock && ++reads === 2) {
        atRelease();
        await held;
      }
      return realGet(key);
    });
    const realNow = Date.now.bind(Date);
    let clock;
    try {
      const slow = panel('openRootCause', YES, d.key);
      await reached;
      const slowLock = await realGet(lock);
      expect(slowLock?.token).toBeTruthy();
      expect(world.kvs.ttls.get(lock)).toEqual({ value: CREATE_LOCK_MS / 1000, unit: 'SECONDS' });
      // Two minutes on, its lock has expired and a newer run takes over.
      clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 2 * 60 * 1000);
      const newer = await takeCreateLock(d.key);
      expect(newer?.token).toBeTruthy();
      expect(newer.token).not.toBe(slowLock.token);
      // The slow run finishes: its item is made, and the newer run's lock is still there.
      resume();
      expect(await slow).toMatchObject({ created: true });
      expect((await realGet(lock))?.token).toBe(newer.token);
    } finally {
      resume();
      clock?.mockRestore();
      spy.mockRestore();
    }
    expect(rootCauses()).toHaveLength(1);
    await drain();
  }, scaled(60000));

  it('linked as the person who clicked: without Link issues nothing is linked for them, and still only one is made', async () => {
    const a = closedVisit('LKU', { summary: 'Extract fan rattling', reported: 30, closed: 29, comment: 'Tightened the fan mounts.' });
    const d = cameBack('LKU', 'Extract fan rattling again', [a]);
    await drain();
    world.jira.deny(TECH, 'LINK_ISSUES', 'LKU');

    const before = world.jira.requests.length;
    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 0, warnings: ['links'] });
    // Every link was asked for as the user, Jira refused each, and the app did not link in their place.
    expect(linkRequests(before).map((r) => r.principal)).toEqual(['user', 'user']);
    expect(world.jira.links).toHaveLength(0);
    // No link to find it by: the key was kept, so the panel and a second click find the same item.
    expect(await world.kvs.get(`rootcause:${d.key}`)).toMatchObject({ issueKey: opened.issueKey });
    expect((await panel('getRootCause', {}, d.key)).rootCause).toMatchObject({ issueKey: opened.issueKey });
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    expect(rootCauses()).toHaveLength(1);
    await drain();
  }, scaled(60000));

  it('a visit in a project where the user may not link: the rest are linked, that one is not', async () => {
    const a = closedVisit('LKA', { summary: 'Loading bay door sticking', reported: 40, closed: 38, comment: 'Greased the tracks.' });
    const b = closedVisit('OTH', { summary: 'Loading bay door sticking', reported: 25, closed: 24, comment: 'Replaced a roller in the contractor yard.', recurrenceOf: [{ issueKey: a.key, distance: 6 }] });
    const d = cameBack('LKA', 'Loading bay door stuck again', [b, a]);
    await drain();
    world.jira.deny(TECH, 'LINK_ISSUES', 'OTH');

    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 2, warnings: ['links'] });
    expect(linksOf(opened.issueKey).sort()).toEqual([a.key, d.key].sort());
    // Its own link is there, so nothing is kept in KVS and a second click finds it through the link.
    expect(await world.kvs.get(`rootcause:${d.key}`)).toBeUndefined();
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    // The visit in the other project is not named or quoted in a work item this project reads.
    const written = JSON.stringify(world.jira.issue(opened.issueKey).fields.description);
    expect(written).not.toContain(b.key);
    expect(written).not.toContain('contractor yard');
    expect(texts(tableOf(opened.issueKey)[2])).toEqual(['2', 'A restricted work item', '–', '–', 'See the linked work items']);
    await drain();
  }, scaled(60000));

  it('a work item with an issue security level: its summary and key stay out of the new work item', async () => {
    const a = closedVisit('SECR', { summary: 'Server room cooling alarm', reported: 15, closed: 14, comment: 'Cleaned the condenser coil.' });
    const d = cameBack('SECR', 'Cooling alarm in the vault server room again', [a]);
    world.jira.restrictIssue(d.key, [TECH, REVIEWER]);
    await drain();

    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 2 });
    const root = world.jira.issue(opened.issueKey);
    // Everyone who can browse the project reads the new item, so it says nothing the restricted one says.
    expect(root.fields.summary).toBe(GENERIC_SUMMARY);
    const written = JSON.stringify(root.fields);
    expect(written).not.toContain('vault server room');
    expect(JSON.stringify(root.fields.description)).not.toContain(d.key);
    const rows = tableOf(opened.issueKey);
    expect(texts(rows[1])).toEqual(['1', expect.any(String), expect.any(String), '"Cleaned the condenser coil."']);
    expect(texts(rows[2])).toEqual(['2', 'A restricted work item', 'Reported again', '–', '–']);
    // The link still ties them together; Jira shows it only to those allowed to see the restricted item.
    expect(linksOf(opened.issueKey).sort()).toEqual([a.key, d.key].sort());
    expect((await panel('getRootCause', {}, d.key)).rootCause).toMatchObject({ issueKey: opened.issueKey, summary: GENERIC_SUMMARY });
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    await drain();
  }, scaled(60000));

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
  }, scaled(60000));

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
  }, scaled(60000));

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
  }, scaled(60000));

  it('a later repeat of the spot finds the root-cause item linked to an earlier visit, and makes no second one', async () => {
    const a = closedVisit('LTR', { summary: 'Gutter overflowing at bay 4', reported: 40, closed: 38, comment: 'Cleared the downpipe.' });
    const b = closedVisit('LTR', { summary: 'Gutter overflowing again', reported: 20, closed: 18, comment: 'Fitted a leaf guard.', recurrenceOf: [{ issueKey: a.key, distance: 6 }] });
    await drain();
    // Opened from the second visit: linked to a and b.
    const first = await panel('openRootCause', YES, b.key);
    expect(first).toMatchObject({ created: true, linked: 2 });

    // The spot comes back a third time. Nothing is linked to the new work item yet.
    const c = cameBack('LTR', 'Gutter overflowing at bay 4 again', [b]);
    await drain();
    expect(linksOf(c.key)).toEqual([]);
    expect(await panel('getRootCause', {}, c.key)).toMatchObject({ rootCause: { issueKey: first.issueKey, done: false }, canCreate: false });
    expect(await panel('getRootCause', {}, c.key, REVIEWER)).toMatchObject({ rootCause: { issueKey: first.issueKey }, canCreate: false });
    expect(await panel('openRootCause', YES, c.key)).toEqual({ issueKey: first.issueKey, created: false });
    expect(rootCauses().map((i) => i.key)).toEqual([first.issueKey]);
    await drain();
  }, scaled(60000));

  it('#490: a click by someone who is not a project admin or Jira admin creates it without the exempt label, says so, and the Done gate asks an admin to add it', async () => {
    const a = closedVisit('NOAD', { summary: 'Door closer snapped', reported: 20, closed: 18, comment: 'Fitted a new closer.' });
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS');
    const d = cameBack('NOAD', 'Door closer snapped again', [a]);
    await drain();

    const opened = await panel('openRootCause', YES, d.key);
    expect(opened).toMatchObject({ created: true, linked: 2, warnings: ['exempt'] });
    expect(world.jira.issue(opened.issueKey).fields.labels).toEqual([ROOT_CAUSE_LABEL]);
    // The Done gate would count the label as the clicker's own: an admin has to add it.
    expect(await gate(opened.issueKey)).toMatchObject({ result: false });
    world.jira.setLabelsAs(REVIEWER, opened.issueKey, [ROOT_CAUSE_LABEL, 'ghostline-exempt']);
    expect(await gate(opened.issueKey)).toEqual({ result: true });
    await drain();
  }, scaled(60000));

  it('Jira will not label it: the key is kept, so a reload and a second click find the same work item', async () => {
    world.jira.addProject('NOLA', 'No labels at all', { labelsOnCreateScreen: false });
    const a = closedVisit('NOLA', { summary: 'Car park barrier stuck up', reported: 20, closed: 19, comment: 'Reset the barrier controller.' });
    const d = cameBack('NOLA', 'Car park barrier stuck again', [a]);
    await drain();

    // Labels are not on the create screen, and the app's label edit is refused too.
    const realHandle = world.jira.handle.bind(world.jira);
    const refuse = vi.spyOn(world.jira, 'handle').mockImplementation(async (req) => {
      const method = String(req.init?.method || 'GET').toUpperCase();
      if (method === 'PUT' && /^\/rest\/api\/3\/issue\/[^/?]+(\?|$)/.test(req.path) && String(req.init?.body ?? '').includes(ROOT_CAUSE_LABEL)) {
        return new Response(JSON.stringify({ errorMessages: ['Labels are switched off.'], errors: {} }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
      return realHandle(req);
    });
    let opened;
    try {
      opened = await panel('openRootCause', YES, d.key);
    } finally {
      refuse.mockRestore();
    }
    expect(opened).toMatchObject({ created: true, linked: 2, warnings: ['labels'] });
    expect(world.jira.issue(opened.issueKey).fields.labels).toEqual([]);
    // A failed label add leaves no grant behind (#490).
    expect(await world.kvs.get(`exemptgrant:${world.jira.issue(opened.issueKey).id}`)).toBeUndefined();
    // Linked, but without its label the links do not find it: the key was kept instead.
    expect(await world.kvs.get(`rootcause:${d.key}`)).toMatchObject({ issueKey: opened.issueKey });
    expect((await panel('getRootCause', {}, d.key)).rootCause).toMatchObject({ issueKey: opened.issueKey });
    expect(await panel('openRootCause', YES, d.key)).toEqual({ issueKey: opened.issueKey, created: false });
    expect(world.jira.issues.size).toBe(3);
    await drain();
  }, scaled(60000));

  it('a work item that repeats nothing is offered nothing', async () => {
    const seed = SAFE_SEEDS[3];
    const issue = await baselinedIssue('ONE', seed);
    expect(await panel('getRootCause', {}, issue.key)).toEqual({ rootCause: null, canCreate: false });
    expect((await panel('openRootCause', YES, issue.key)).error).toBe('No earlier repair of this spot is recorded on this work item.');
    expect(world.jira.issues.size).toBe(1);
  }, scaled(60000));
});
