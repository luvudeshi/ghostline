/**
 * #448, read side: the panel's getState answers with the stored record as the signed-in user may read it.
 * A work item hidden from them (issue security) is not named: not in the reasons, the flag details or the
 * flag sources of a reused photo, and not in "came back". Someone inside the security level sees every key.
 * Real handlers, fake Forge + Jira + Claude.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, drain, state, photosFor, baselinedIssue, uploadAfter, panel, SAFE_SEEDS, TECH, REVIEWER, ADMIN, REPORTER } = h;
const { scene } = await import('./fakes/images.js');
const { setState } = await import('../../src/pipeline/jira.js');

h.installLifecycle();

const HIDDEN = 'another work item';
/** Jira calls of one kind made since `from` (an index into the fake's request log). */
const callsSince = (from, path) => world.jira.requests.slice(from).filter((r) => r.path === path);

describe('#448 panel getState: a work item hidden by issue security is not named', () => {
  it('reused photo: the source is "another work item" for an outsider, and named for someone inside the level', async () => {
    const [sa, sb] = [SAFE_SEEDS[4], SAFE_SEEDS[5]];
    const pa = await photosFor(sa);
    const a = await baselinedIssue('HKR', sa);
    await uploadAfter(a.key, pa.afterFixed);
    await drain();
    expect(state(a.key).status).toBe('pass');
    world.jira.restrictIssue(a.key, [REVIEWER, ADMIN]);

    const b = await baselinedIssue('HKR', sb);
    await uploadAfter(b.key, pa.afterFixed); // the very same photo, on a work item the technician can see
    await drain();
    expect(state(b.key).status).toBe('fail');
    // The write side of #448 no longer puts A's key in this text (restrictedWrites.e2e.test.js). Records
    // written before it still hold the key, and this is the test for those: put it back as it was written.
    const fresh = state(b.key).verdict;
    const named = (t) => String(t).replace(HIDDEN, a.key);
    await setState(b.key, { verdict: { ...fresh, reasons: fresh.reasons.map(named), flags: fresh.flags.map((f) => ({ ...f, detail: named(f.detail) })) } });
    expect(state(b.key).verdict.reasons[0]).toBe(`The after photo is already attached to ${a.key}.`);
    const stored = JSON.stringify(state(b.key));

    const tech = await panel('getState', {}, b.key, TECH);
    expect(tech.error).toBeUndefined();
    expect(JSON.stringify(tech)).not.toContain(a.key);
    expect(tech.state.status).toBe('fail');
    expect(tech.state.verdict.reasons[0]).toBe(`The after photo is already attached to ${HIDDEN}.`);
    const flag = tech.state.verdict.flags.find((f) => f.code === 'after_reused_from_other_issue');
    expect(flag).toMatchObject({ hard: true, detail: `The after photo is already attached to ${HIDDEN}.`, sources: [] });
    // The rest of the answer is the record as stored: same photos, same after photo, its own key.
    expect(tech.issueKey).toBe(b.key);
    expect(tech.state.verdict.after.attachmentId).toBe(state(b.key).verdict.after.attachmentId);

    const reviewer = await panel('getState', {}, b.key, REVIEWER);
    expect(reviewer.state.verdict.reasons[0]).toBe(`The after photo is already attached to ${a.key}.`);
    expect(reviewer.state.verdict.flags.find((f) => f.code === 'after_reused_from_other_issue').sources).toEqual([a.key]);
    // Reading changes nothing: the record is the one the check wrote.
    expect(JSON.stringify(state(b.key))).toBe(stored);
  }, scaled(60000));

  it('came back: the hidden earlier work item is one "hidden" entry without its key or its photo distance', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('HKC', seed);
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    world.jira.restrictIssue(first.key, [REVIEWER, ADMIN]);
    const again = await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 });
    const created = new Date().toISOString();
    const second = world.jira.createIssue({ projectKey: 'HKC', summary: 'Panel cracked again', reporter: REPORTER, assignee: TECH, status: 'todo', created, attachments: [{ filename: 'IMG_again.jpg', bytes: again, created }] });
    await drain();
    expect(state(second.key).recurrenceOf.map((r) => r.issueKey)).toEqual([first.key]);

    const tech = await panel('getState', {}, second.key, TECH);
    expect(tech.state.recurrenceOf).toEqual([{ issueKey: HIDDEN, distance: null, hidden: true }]);
    expect(JSON.stringify(tech)).not.toContain(first.key);
    // The panel asks about the entry it was given: the answer is "hidden", never an error.
    expect(await panel('getRecurrence', { earlierKey: HIDDEN }, second.key, TECH)).toEqual({ hidden: true });

    const reviewer = await panel('getState', {}, second.key, REVIEWER);
    expect(reviewer.state.recurrenceOf).toEqual(state(second.key).recurrenceOf);
    expect((await panel('getRecurrence', { earlierKey: first.key }, second.key, REVIEWER)).issueKey).toBe(first.key);
  }, scaled(60000));

  it('several earlier work items: the ones the user can see keep their entries, the hidden ones share one, last', async () => {
    const mk = (summary) => world.jira.createIssue({ projectKey: 'HKM', summary, reporter: REPORTER, assignee: TECH, status: 'done' });
    const [seenA, hiddenB, hiddenC, seenD] = ['Valve weeping', 'Vault valve', 'Vault pipe', 'Valve weeping again'].map(mk);
    world.jira.restrictIssue(hiddenB.key, [REVIEWER]);
    world.jira.restrictIssue(hiddenC.key, [REVIEWER]);
    const current = world.jira.createIssue({ projectKey: 'HKM', summary: 'Leak on condensate pipe above AHU-2', reporter: REPORTER, assignee: TECH, status: 'inprogress' });
    await setState(current.key, {
      status: 'uncertain',
      // An old record holds a bare key; the closest match (distance 2) is hidden.
      recurrenceOf: [{ issueKey: hiddenB.key, distance: 2 }, { issueKey: seenA.key, distance: 6 }, hiddenC.key, { issueKey: seenD.key, distance: 9 }],
      verdict: {
        verdict: 'uncertain',
        confidence: 60,
        reasons: ['Same chilled water pipe, valve and asset tag CHW-PR-112.', `The after photo closely resembles a photo on ${hiddenB.key}.`],
        flags: [{ code: 'after_similar_to_other_issue', hard: false, detail: `Looks like the photo on ${hiddenB.key}`, sources: [hiddenB.key] }],
        resolutionComment: `Same joint as ${seenA.key} and ${hiddenC.key}, above AHU-2.`,
      },
      review: null,
    });

    const tech = await panel('getState', {}, current.key, TECH);
    expect(tech.state.recurrenceOf).toEqual([
      { issueKey: seenA.key, distance: 6 },
      { issueKey: seenD.key, distance: 9 },
      { issueKey: HIDDEN, distance: null, hidden: true },
    ]);
    expect(tech.state.verdict).toMatchObject({
      // Equipment tags are not work item keys (#450): they stay as written.
      reasons: ['Same chilled water pipe, valve and asset tag CHW-PR-112.', `The after photo closely resembles a photo on ${HIDDEN}.`],
      flags: [{ detail: `Looks like the photo on ${HIDDEN}`, sources: [] }],
      resolutionComment: `Same joint as ${seenA.key} and ${HIDDEN}, above AHU-2.`,
    });
    for (const k of [hiddenB.key, hiddenC.key]) expect(JSON.stringify(tech)).not.toContain(k);

    const reviewer = await panel('getState', {}, current.key, REVIEWER);
    expect(reviewer.state.recurrenceOf).toEqual(state(current.key).recurrenceOf);
    expect(reviewer.state.verdict.resolutionComment).toBe(`Same joint as ${seenA.key} and ${hiddenC.key}, above AHU-2.`);
  }, scaled(60000));

  it('a record that names no other work item costs no extra Jira call, and its own key always stays', async () => {
    const issue = world.jira.createIssue({ projectKey: 'HKN', summary: 'Door closer', reporter: REPORTER, assignee: TECH, status: 'inprogress' });
    await setState(issue.key, {
      status: 'uncertain',
      recurrenceOf: [],
      verdict: { verdict: 'uncertain', confidence: 60, reasons: [`Glare on the after photo of ${issue.key}.`], flags: [], resolutionComment: 'Adjusted the closer.' },
    });
    const from = world.jira.requests.length;
    const res = await panel('getState', {}, issue.key, TECH);
    expect(res.state.verdict.reasons).toEqual([`Glare on the after photo of ${issue.key}.`]);
    expect(res.state.recurrenceOf).toEqual([]);
    expect(callsSince(from, '/rest/api/3/issue/bulkfetch')).toEqual([]);
    expect(callsSince(from, '/rest/api/3/project/search')).toEqual([]);
    // No record at all: the empty state, as before.
    const bare = world.jira.createIssue({ projectKey: 'HKN', summary: 'Hinge', reporter: REPORTER, assignee: TECH, status: 'todo' });
    expect((await panel('getState', {}, bare.key, TECH)).state).toMatchObject({ status: 'none', verdict: null, recurrenceOf: [] });
  }, scaled(60000));
});
