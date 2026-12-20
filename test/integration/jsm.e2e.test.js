/**
 * #73 Jira Service Management, end to end (real handlers, fake Forge + Jira + Claude):
 *  - on a service project the evidence comment is an internal note, so the requester never reads
 *    certainty, photo checks or "Done is blocked" in the portal;
 *  - a PASS adds exactly one short public reply; FAIL adds none;
 *  - software and business projects (the GHST sample project is one or the other) keep posting one
 *    plain public comment, with no comment properties.
 * #279: the same rule for Ghostline's other comments (came back, the review decision): internal notes
 * on a service project, unchanged elsewhere.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, state, labels, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, REPORTER, TECH } = h;
const { APP_ACCOUNT_ID } = await import('./fakes/jira.js');
const { scene } = await import('./fakes/images.js');

h.installLifecycle();

const INTERNAL = { key: 'sd.public.comment', value: { internal: true } };
const textOf = (node) => (node?.text || '') + (node?.content || []).map(textOf).join(' ');
const appComments = (key) => world.jira.comments(key).filter((c) => c.author.accountId === APP_ACCOUNT_ID);
/** What a requester sees in the portal: public comments only. */
const portalComments = (key) => world.jira.comments(key).filter((c) => c.jsdPublic !== false);

/** A facilities request on a Jira Service Management project, baselined, with the technician's public comment. */
async function serviceRequest(projectKey, seed, comment) {
  world.jira.addProject(projectKey, 'Facilities requests', { projectTypeKey: 'service_desk' });
  const issue = await baselinedIssue(projectKey, seed);
  world.jira.addCommentAs(issue.key, TECH, comment);
  return issue;
}

describe('#73 Jira Service Management requests', () => {
  it('PASS: the evidence comment is an internal note and the requester gets one short public reply', async () => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    const issue = await serviceRequest('FACP', seed, 'Replaced the cracked panel and sealed the edges.');

    await uploadAfter(issue.key, p.afterFixed);
    const log = await drain();
    const verify = log.find((l) => l.queue === 'ghostline-verify');
    expect(verify.result.effects.errors).toEqual([]);
    expect(verify.result.effects.actions).toContain('public-reply');
    expect(state(issue.key).status).toBe('pass');

    const mine = appComments(issue.key);
    expect(mine).toHaveLength(2);
    const [evidence, reply] = mine;
    // The evidence comment: full detail, internal.
    expect(evidence.body.content[0]?.attrs?.panelType).toBe('success');
    expect(evidence.properties).toEqual([INTERNAL]);
    expect(evidence.jsdPublic).toBe(false);
    // The public reply: one plain sentence about the request.
    expect(reply.properties).toBeUndefined();
    expect(reply.jsdPublic).toBe(true);
    expect(reply.body.content).toHaveLength(1);
    const defectLabel = state(issue.key).baseline.defectLabel;
    expect(textOf(reply.body)).toBe(
      `Your request has been checked: the after photo shows "${defectLabel}" fixed. The photo is attached to this request.`,
    );

    // The portal shows the technician's comment and the short reply, and nothing forensic.
    const portal = portalComments(issue.key).map((c) => textOf(c.body));
    expect(portal).toHaveLength(2);
    expect(portal.join('\n')).not.toMatch(/\d+%|Sure|Ghostline|photo checks|Claude|Done is blocked|another work item/i);

    expect(labels(issue.key)).toContain('ghostline-verified');
    expect(world.jira.issue(issue.key).fields.attachment.some((a) => a.filename.startsWith('ghostline-evidence-'))).toBe(true);
  }, scaled(60000));

  it('FAIL: one internal note, nothing new in the portal', async () => {
    const seed = SAFE_SEEDS[2];
    const p = await photosFor(seed);
    const issue = await serviceRequest('FACF', seed, 'Fixed.');

    await uploadAfter(issue.key, p.afterBroken);
    const log = await drain();
    const verify = log.find((l) => l.queue === 'ghostline-verify');
    expect(verify.result.effects.errors).toEqual([]);
    expect(verify.result.effects.actions).not.toContain('public-reply');
    expect(state(issue.key).status).toBe('fail');

    const mine = appComments(issue.key);
    expect(mine).toHaveLength(1);
    expect(mine[0].body.content[0]?.attrs?.panelType).toBe('error');
    expect(mine[0].properties).toEqual([INTERNAL]);
    expect(mine[0].jsdPublic).toBe(false);
    // Only the technician's own comment is public.
    expect(portalComments(issue.key).map((c) => c.author.accountId)).toEqual([TECH]);
    expect(labels(issue.key)).toContain('ghostline-fail');
  }, scaled(60000));

  // The sample data installer creates GHST as a software project, or a business one where software is not offered.
  it.each(['software', 'business'])('%s project, like the GHST samples: one plain public comment, no properties, no reply', async (projectTypeKey) => {
    const seed = SAFE_SEEDS[1];
    const p = await photosFor(seed);
    world.jira.addProject('GHST', 'Ghostline samples', { projectTypeKey });
    const issue = await baselinedIssue('GHST', seed);
    world.jira.addCommentAs(issue.key, TECH, 'Replaced the cracked panel and sealed the edges.');

    await uploadAfter(issue.key, p.afterFixed);
    const log = await drain();
    const verify = log.find((l) => l.queue === 'ghostline-verify');
    expect(verify.result.effects.errors).toEqual([]);
    expect(verify.result.effects.actions).not.toContain('public-reply');
    expect(state(issue.key).status).toBe('pass');

    const mine = appComments(issue.key);
    expect(mine).toHaveLength(1);
    expect(mine[0].body.content[0]?.attrs?.panelType).toBe('success');
    expect(mine[0].properties).toBeUndefined();
    expect(mine[0].jsdPublic).toBeUndefined();
  }, scaled(60000));
});

describe('#279 the comments Ghostline writes for the team', () => {
  /** A request that was verified and closed, then the same spot reported again: the second work item. */
  async function reportedAgain(projectKey, seed) {
    const p = await photosFor(seed);
    const first = await baselinedIssue(projectKey, seed);
    world.jira.addCommentAs(first.key, TECH, 'Replaced the cracked panel and sealed the edges.');
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    const created = new Date().toISOString();
    const second = world.jira.createIssue({
      projectKey,
      summary: 'Panel cracked again',
      reporter: REPORTER,
      assignee: TECH,
      status: 'todo',
      created,
      attachments: [{ filename: 'IMG_again.jpg', bytes: await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 }), created }],
    });
    await drain();
    expect(state(second.key).recurrenceOf.map((r) => r.issueKey)).toEqual([first.key]);
    return { first, second };
  }
  const cameBackNotes = (key) => appComments(key).filter((c) => /This problem came back\./.test(textOf(c.body)));

  it('came back, on a service project: the history comment is an internal note, and the portal shows none of it', async () => {
    world.jira.addProject('FACR', 'Facilities requests', { projectTypeKey: 'service_desk' });
    const { first, second } = await reportedAgain('FACR', SAFE_SEEDS[26]);

    const notes = cameBackNotes(second.key);
    expect(notes).toHaveLength(1);
    expect(notes[0].properties).toEqual([INTERNAL]);
    expect(notes[0].jsdPublic).toBe(false);
    // The requester of the second request reads nothing from Ghostline: no key of another request, no history.
    const portal = portalComments(second.key).map((c) => textOf(c.body)).join('\n');
    expect(portal).not.toContain(first.key);
    expect(portal).not.toMatch(/came back|closed as fixed|Ghostline/i);
    expect(portalComments(second.key).filter((c) => c.author.accountId === APP_ACCOUNT_ID)).toEqual([]);
  }, scaled(60000));

  it('came back, on a software project: the history comment is posted as it always was', async () => {
    world.jira.addProject('RECS', 'Facilities', { projectTypeKey: 'software' });
    const { second } = await reportedAgain('RECS', SAFE_SEEDS[26]);

    const notes = cameBackNotes(second.key);
    expect(notes).toHaveLength(1);
    expect(notes[0].properties).toBeUndefined();
    expect(notes[0].jsdPublic).toBeUndefined();
  }, scaled(60000));

  it('a review decision on a service project: the reviewer note and the certainty stay internal', async () => {
    const seed = SAFE_SEEDS[2];
    const p = await photosFor(seed);
    const issue = await serviceRequest('FACV', seed, 'Fixed.');
    await uploadAfter(issue.key, p.afterBroken);
    await drain();
    expect(state(issue.key).status).toBe('fail');
    const before = appComments(issue.key).length;

    const r = await audit('submitReview', { issueKey: issue.key, decision: 'reject', note: 'Still cracked on site. Send the technician back.' });
    expect(r).toMatchObject({ ok: true, status: 'override_fail' });

    const mine = appComments(issue.key);
    expect(mine).toHaveLength(before + 1);
    const decision = mine.at(-1);
    expect(textOf(decision.body)).toMatch(/Ghostline review:.*Fix rejected\./);
    expect(textOf(decision.body)).toContain('Reviewer note: Still cracked on site. Send the technician back.');
    expect(decision.properties).toEqual([INTERNAL]);
    expect(decision.jsdPublic).toBe(false);
    // The portal still shows only the technician's own comment.
    expect(portalComments(issue.key).map((c) => c.author.accountId)).toEqual([TECH]);
  }, scaled(60000));
});
