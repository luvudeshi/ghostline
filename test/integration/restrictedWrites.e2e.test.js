/**
 * #448, write side: what Ghostline writes on a work item for everyone who can see it (the stored record's
 * text, the comments, the evidence card's history note, the Teamwork Graph text) does not name a matched
 * work item that sits behind an issue security level this one doesn't share. The key is kept only in
 * `flags[].sources` and `recurrenceOf`, which the read side redacts per viewer (panelHiddenKeys.e2e.test.js).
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
const { cardRecurrences } = await import('../../src/jobs/effects.js');
const { buildEvidenceText } = await import('../../src/graph/publish.js');
const { recurrenceNote } = await import('../../src/pipeline/card.js');

h.installLifecycle();

const UNNAMED = 'another work item';
const REUSED = 'after_reused_from_other_issue';
/** Everything Jira holds as a comment on the work item, as one string (text, links and smart-link URLs). */
const commentsOf = (key) => JSON.stringify(world.jira.comments(key).map((c) => c.body));
/** The stored record without the two lists that keep the key on purpose. */
const textOf = (s) => JSON.stringify({ ...s, recurrenceOf: null, verdict: s.verdict && { ...s.verdict, flags: (s.verdict.flags || []).map(({ sources, ...f }) => f) } });

describe('#448 write side: a restricted match is not named in what Ghostline writes', () => {
  it('reused photo: the record text and the evidence comment say "another work item"; `sources` keeps the key', async () => {
    const [sa, sb] = [SAFE_SEEDS[4], SAFE_SEEDS[5]];
    const pa = await photosFor(sa);
    const a = await baselinedIssue('RWR', sa);
    await uploadAfter(a.key, pa.afterFixed);
    await drain();
    expect(state(a.key).status).toBe('pass');
    // A is now behind an issue security level: only the reviewer and the admin can see it.
    world.jira.restrictIssue(a.key, [REVIEWER, ADMIN]);

    const b = await baselinedIssue('RWR', sb);
    await uploadAfter(b.key, pa.afterFixed); // the very same photo, on a work item everyone on the project can see
    await drain();
    const s = state(b.key);
    expect(s.status).toBe('fail'); // the check itself is unchanged: a reused photo still fails
    expect(s.verdict.reasons[0]).toBe(`The after photo is already attached to ${UNNAMED}.`);
    const flag = s.verdict.flags.find((f) => f.code === REUSED);
    expect(flag).toMatchObject({ hard: true, detail: `The after photo is already attached to ${UNNAMED}.`, sources: [a.key] });
    expect(textOf(s)).not.toContain(a.key);
    // The evidence comment is built from that text, and every comment is read by everyone on the work item.
    expect(world.jira.comments(b.key).length).toBeGreaterThan(0);
    expect(commentsOf(b.key)).not.toContain(a.key);
    expect(world.jira.commentTexts(b.key).join('\n')).toContain(UNNAMED);

    // Read side (part 1): the technician gets no key at all; someone inside the level gets it in `sources`.
    const tech = await panel('getState', {}, b.key, TECH);
    expect(JSON.stringify(tech)).not.toContain(a.key);
    const reviewer = await panel('getState', {}, b.key, REVIEWER);
    expect(reviewer.state.verdict.flags.find((f) => f.code === REUSED).sources).toEqual([a.key]);
  }, scaled(60000));

  it('reused photo from a work item with no security level: named, as before', async () => {
    const [sa, sb] = [SAFE_SEEDS[6], SAFE_SEEDS[7]];
    const pa = await photosFor(sa);
    const a = await baselinedIssue('RWO', sa);
    await uploadAfter(a.key, pa.afterFixed);
    await drain();
    const b = await baselinedIssue('RWO', sb);
    await uploadAfter(b.key, pa.afterFixed);
    await drain();
    const s = state(b.key);
    expect(s.verdict.reasons[0]).toBe(`The after photo is already attached to ${a.key}.`);
    expect(s.verdict.flags.find((f) => f.code === REUSED)).toMatchObject({ detail: `The after photo is already attached to ${a.key}.`, sources: [a.key] });
    expect(commentsOf(b.key)).toContain(a.key);
  }, scaled(60000));

  it('came back: the earlier work item is linked and stored as restricted, and no comment, card note or graph text names it', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('RWC', seed);
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    world.jira.restrictIssue(first.key, [REVIEWER, ADMIN]);

    const again = await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 });
    const created = new Date().toISOString();
    const second = world.jira.createIssue({ projectKey: 'RWC', summary: 'Panel cracked again', reporter: REPORTER, assignee: TECH, status: 'todo', created, attachments: [{ filename: 'IMG_again.jpg', bytes: again, created }] });
    await drain();
    const s = state(second.key);
    expect(s.recurrenceOf).toEqual([{ issueKey: first.key, distance: expect.any(Number), restricted: true }]);
    // Still linked: Jira hides a link from anyone who can't see the linked work item.
    expect(world.jira.links).toContainEqual(expect.objectContaining({ type: 'Relates', inward: second.key, outward: first.key }));
    const texts = world.jira.commentTexts(second.key).join('\n');
    expect(texts).toContain('This problem came back.');
    expect(texts).toContain('That work item is restricted, so it is not named here.');
    expect(commentsOf(second.key)).not.toContain(first.key);

    // Later writers read the mark: the evidence card's history note and the Teamwork Graph text.
    expect(cardRecurrences(s.recurrenceOf)).toEqual([{ unnamed: 1 }]);
    expect(recurrenceNote(cardRecurrences(s.recurrenceOf)).map((r) => r.text).join('')).toBe(`Came back. Closed as fixed before in ${UNNAMED}.`);
    const graphText = buildEvidenceText(world.jira.mustIssue(second.key), { ...s, status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 60, reasons: [], flags: [] } });
    expect(graphText).toContain(`closed as Done before in ${UNNAMED} (same asset`);
    expect(graphText).not.toContain(first.key);

    // The whole flow to a verdict: nothing written along the way names it either.
    await uploadAfter(second.key, p.afterFixed);
    await drain();
    expect(state(second.key).verdict).toBeTruthy();
    expect(state(second.key).recurrenceOf).toEqual(s.recurrenceOf);
    expect(textOf(state(second.key))).not.toContain(first.key);
    expect(commentsOf(second.key)).not.toContain(first.key);

    // Read side: the technician sees one unnamed entry; someone inside the level sees the key.
    const tech = await panel('getState', {}, second.key, TECH);
    expect(JSON.stringify(tech)).not.toContain(first.key);
    const reviewer = await panel('getState', {}, second.key, REVIEWER);
    expect(reviewer.state.recurrenceOf.map((r) => r.issueKey)).toEqual([first.key]);
  }, scaled(90000));
});
