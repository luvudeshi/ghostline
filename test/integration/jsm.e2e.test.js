/**
 * #73 Jira Service Management, end to end (real handlers, fake Forge + Jira + Claude):
 *  - on a service project the evidence comment is an internal note, so the requester never reads
 *    certainty, photo checks or "Done is blocked" in the portal;
 *  - a PASS adds exactly one short public reply; FAIL adds none;
 *  - software and business projects (the GHST sample project is one or the other) keep posting one
 *    plain public comment, with no comment properties.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, drain, state, labels, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, TECH } = h;
const { APP_ACCOUNT_ID } = await import('./fakes/jira.js');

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
  }, 60000);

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
  }, 60000);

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
  }, 60000);
});
