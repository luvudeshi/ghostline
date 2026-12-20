/**
 * E2E: the verify enqueue lock (src/store/verifyLock.js). Two verify requests for the same work item
 * and AFTER photo within a second used to both pass the "a verify job is already running" check and
 * run the paid model check twice (#327). Now one job is queued, the other request attaches to it, the
 * job releases the lock when it ends (also on error), and the Done-transition and reopen paths work
 * as before.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, drain, state, labels, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, TECH, REVIEWER } = h;
const { verifyLockKey, VERIFY_LOCK_MS } = await import('../../src/store/verifyLock.js');

h.installLifecycle();

const verifyJobs = () => world.queue.filter((j) => j.queueKey === 'ghostline-verify');
const lockKeys = () => [...world.kvs.store.keys()].filter((k) => k.startsWith('lock:verify:'));
const compares = () => world.claude.byKind.compare ?? 0;

/** A baselined work item with an AFTER photo attached from Jira (no panel, so nothing is queued yet). */
async function withAfterPhoto(projectKey, seedIdx) {
  const seed = SAFE_SEEDS[seedIdx];
  const p = await photosFor(seed);
  const issue = await baselinedIssue(projectKey, seed);
  const att = world.jira.addAttachment(issue.key, { filename: 'IMG_20261217_1030.jpg', bytes: p.afterFixed, author: TECH });
  expect((await drain()).filter((l) => l.queue)).toEqual([]);
  return { issue, afterId: String(att.id), p };
}

describe('verify enqueue lock', () => {
  it('two verify requests at the same moment -> one job, one model check; the second attaches to it', async () => {
    const { issue, afterId } = await withAfterPhoto('VLK', 3);
    const before = compares();

    const answers = await Promise.all([
      panel('requestVerify', { afterAttachmentId: afterId }, issue.key),
      panel('requestVerify', { afterAttachmentId: afterId }, issue.key),
    ]);
    expect(answers).toEqual(expect.arrayContaining([{ queued: true }, { queued: true, alreadyQueued: true }]));
    expect(verifyJobs()).toHaveLength(1);
    expect(verifyJobs()[0].body.lock).toEqual(expect.objectContaining({ token: expect.any(String) }));
    expect(lockKeys()).toEqual([verifyLockKey(issue.key, afterId)]);
    expect(world.kvs.ttls.get(verifyLockKey(issue.key, afterId))).toEqual({ value: VERIFY_LOCK_MS / 1000, unit: 'SECONDS' });

    const log = await drain();
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
    expect(compares() - before).toBe(1);
    expect(state(issue.key).status).toBe('pass');
    // The job released the lock when it finished.
    expect(lockKeys()).toEqual([]);
  }, scaled(60000));

  it('the lock is released when the job ends in an error, and a later request queues again', async () => {
    const { issue, afterId, p } = await withAfterPhoto('VLE', 4);
    expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key)).toEqual({ queued: true });
    expect(lockKeys()).toHaveLength(1);
    // The photo is removed before the job runs: the job ends in an error.
    world.jira.removeAttachment(afterId);
    const log = await drain();
    expect(log.find((l) => l.queue === 'ghostline-verify').result).toMatchObject({ ok: false, skipped: 'no-after-photo' });
    expect(lockKeys()).toEqual([]);

    // A new photo verifies normally.
    const att = world.jira.addAttachment(issue.key, { filename: 'IMG_20261217_1100.jpg', bytes: p.afterFixed, author: TECH });
    await drain();
    expect(await panel('requestVerify', { afterAttachmentId: String(att.id) }, issue.key)).toEqual({ queued: true });
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect(lockKeys()).toEqual([]);
  }, scaled(60000));

  it('Done-transition path: verifies as before and releases the lock; a held lock makes it stand back', async () => {
    const { issue } = await withAfterPhoto('VLD', 5);
    world.jira.setLabelsAs(REVIEWER, issue.key, ['ghostline-exempt']);

    // Another request is queuing this same check right now: the trigger leaves it to that one.
    const afterId = String(world.jira.issue(issue.key).fields.attachment.at(-1).id);
    const key = verifyLockKey(issue.key, afterId);
    const now = Date.now();
    await world.kvs.set(key, { token: 'other', at: new Date(now).toISOString(), until: new Date(now + VERIFY_LOCK_MS).toISOString() });
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    let log = await drain();
    expect(log.filter((l) => l.trigger === 'avi:jira:updated:issue').map((l) => l.result.reason)).toContain('job-in-flight');
    expect(log.filter((l) => l.queue)).toEqual([]);
    expect(await world.kvs.get(key)).toMatchObject({ token: 'other' }); // never another request's lock

    // Without it: the backup path queues the check, which passes and lets go of its lock.
    await world.kvs.delete(key);
    expect((await world.jira.transitionAs(TECH, issue.key, 'inprogress')).status).toBe(204);
    await drain();
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    log = await drain();
    expect(log.filter((l) => l.trigger === 'avi:jira:updated:issue').map((l) => l.result.reason)).toContain('verify-queued');
    expect(log.filter((l) => l.queue === 'ghostline-verify')).toHaveLength(1);
    expect(state(issue.key).status).toBe('pass');
    expect(labels(issue.key)).toEqual(expect.arrayContaining(['ghostline-exempt', 'ghostline-verified']));
    expect(lockKeys()).toEqual([]);
  }, scaled(60000));

  it('reopen path: a reopened work item verifies its new after photo once', async () => {
    const seed = SAFE_SEEDS[6];
    const p = await photosFor(seed);
    const issue = await baselinedIssue('VLR', seed);
    await uploadAfter(issue.key, p.afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    await drain();
    expect((await world.jira.transitionAs(h.REPORTER, issue.key, 'inprogress')).status).toBe(204);
    await drain();
    expect(state(issue.key).status).toBe('baselined');
    expect(lockKeys()).toEqual([]);

    const before = compares();
    const up = await uploadAfter(issue.key, p.afterFixed2 ?? p.afterFixed);
    expect(up).toMatchObject({ queued: true });
    await drain();
    expect(compares() - before).toBeLessThanOrEqual(1);
    expect(['pass', 'fail', 'uncertain']).toContain(state(issue.key).status);
    expect(state(issue.key).verdict.after.attachmentId).toBe(up.attachmentId);
    expect(lockKeys()).toEqual([]);
  }, scaled(60000));
});
