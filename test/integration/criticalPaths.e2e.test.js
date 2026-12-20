/**
 * E2E: refusal and error paths on the critical path that other suites reach only from the happy side
 * (real handlers, fake Forge + Jira + Claude):
 *   - review (src/resolvers/audit.js applyReview): a reopened work item's old verdict, a capture record
 *     that can't be read, a long note;
 *   - panel (src/resolvers/panel.js): a failed queue push lets go of the verify lock; "Close as
 *     verified" never gets a record changed outside Ghostline, or a user without Transition, to Done.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, panel, drain, gate, state, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, REPORTER, TECH, REVIEWER } = h;

h.installLifecycle();

const reviewRows = (issueKey) => world.sql.tables.get('review_decisions')?.rows.filter((r) => r.issue_key === issueKey) ?? [];
const statusCategory = (key) => world.jira.issue(key).fields.status.statusCategory.key;
const lockKeys = () => [...world.kvs.store.keys()].filter((k) => k.startsWith('lock:verify:'));
const verifyJobs = () => world.queue.filter((j) => j.queueKey === 'ghostline-verify');

/** A work item whose AFTER photo, captured in the panel by TECH (the assignee), was judged by the model with the given certainty. */
async function judgedIssue(projectKey, seedIdx, { confidence = 55 } = {}) {
  const seed = SAFE_SEEDS[seedIdx];
  const marker = `mkcrit${seedIdx}${projectKey.toLowerCase()}`;
  world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: confidence } });
  const issue = await baselinedIssue(projectKey, seed, { summary: `Cracked panel ${marker}` });
  await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
  await drain();
  return issue;
}

describe('review refusals', () => {
  it('a reopened work item keeps its old verdict, but nobody can approve it back to Done without a new photo', async () => {
    const issue = await judgedIssue('CRR', 2, { confidence: 95 });
    expect(state(issue.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    await drain();
    expect((await world.jira.transitionAs(REPORTER, issue.key, 'inprogress')).status).toBe(204);
    await drain();
    const reopened = state(issue.key);
    expect(reopened.status).toBe('baselined');
    expect(reopened.verdict?.after?.attachmentId).toBeTruthy(); // the old photo is still attached and named

    // An override_pass here would open the gate on the photo taken before the reopen.
    for (const decision of ['approve', 'reject']) {
      const r = await audit('submitReview', { issueKey: issue.key, decision }, REVIEWER);
      expect(r.error).toBe('Ghostline has no current result on this work item to review.');
    }
    expect(state(issue.key)).toEqual(reopened);
    expect(reviewRows(issue.key)).toHaveLength(0);
    expect((await gate(issue.key)).result).toBe(false);
  }, scaled(60000));

  it('security: a capture record that cannot be read refuses the review and changes nothing; it decides once KVS answers', async () => {
    const issue = await judgedIssue('CRC', 3);
    const k = issue.key;
    expect(state(k).status).toBe('uncertain');
    // The technician captured it, then someone else became the assignee: only the capture record knows.
    world.jira.issue(k).fields.assignee = world.jira.userRef(REPORTER);
    const before = state(k);
    const realGet = world.kvs.get.bind(world.kvs);
    const spy = vi.spyOn(world.kvs, 'get').mockImplementation(async (key) => {
      if (String(key).startsWith('capturer:')) throw new Error('KVS unavailable');
      return realGet(key);
    });
    try {
      // Never "nobody captured it": the reviewer could be the technician.
      for (const who of [TECH, REVIEWER]) {
        const r = await audit('submitReview', { issueKey: k, decision: 'approve' }, who);
        expect(r.error).toBe("Ghostline couldn't check who took this after photo, so nothing was changed. Try again in a moment.");
      }
    } finally {
      spy.mockRestore();
    }
    expect(state(k)).toEqual(before);
    expect(reviewRows(k)).toHaveLength(0);
    expect((await gate(k)).result).toBe(false);

    expect((await audit('submitReview', { issueKey: k, decision: 'approve' }, TECH)).error).toMatch(/your own fix/);
    expect(await audit('submitReview', { issueKey: k, decision: 'approve' }, REVIEWER)).toEqual({ ok: true, status: 'override_pass' });
    await drain();
  }, scaled(60000));

  it('a reviewer note is trimmed and capped at 1000 characters wherever it is kept', async () => {
    const issue = await judgedIssue('CRN', 5);
    const k = issue.key;
    const note = `   ${'n'.repeat(1200)}   `;
    expect(await audit('submitReview', { issueKey: k, decision: 'reject', note }, REVIEWER)).toMatchObject({ ok: true, status: 'override_fail' });
    expect(state(k).review.note).toBe('n'.repeat(1000));
    const rows = reviewRows(k);
    expect(rows).toHaveLength(1);
    expect(Object.values(rows[0]).find((v) => typeof v === 'string' && v.startsWith('nnn'))).toBe('n'.repeat(1000));
    await drain();
  }, scaled(60000));
});

describe('panel: verify and close refusals', () => {
  it('a failed queue push restores the status and lets go of the verify lock, so "Try again" queues at once', async () => {
    const seed = SAFE_SEEDS[6];
    const issue = await baselinedIssue('CRQ', seed);
    const att = world.jira.addAttachment(issue.key, { filename: 'IMG_20261218_0900.jpg', bytes: (await photosFor(seed)).afterFixed, author: TECH });
    await drain();
    const afterId = String(att.id);
    // The queue refuses every push (src/jobs/enqueue.js tries once more without concurrency).
    const spy = vi.spyOn(world.pushes, 'push').mockImplementation(() => {
      throw new Error('Queue is unavailable');
    });
    let r;
    try {
      r = await panel('requestVerify', { afterAttachmentId: afterId }, issue.key);
    } finally {
      spy.mockRestore();
    }
    expect(r.error).toMatch(/Queue is unavailable/);
    expect(state(issue.key).status).toBe('baselined');
    expect(lockKeys()).toEqual([]);
    expect(verifyJobs()).toEqual([]);

    // The retry is a real check, not "already running" on a lock no job will ever release.
    expect(await panel('requestVerify', { afterAttachmentId: afterId }, issue.key)).toEqual({ queued: true });
    expect(verifyJobs()).toHaveLength(1);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect(lockKeys()).toEqual([]);
  }, scaled(60000));

  it('security: "Close as verified" on a pass written outside Ghostline is stopped by the gate; nothing moves to Done', async () => {
    const issue = await judgedIssue('CRF', 7);
    const k = issue.key;
    expect(state(k).status).toBe('uncertain');
    // An editor rewrites the property (PUT /issue/{key}/properties/ghostline), keeping the real photo id.
    world.jira.issue(k).properties.ghostline = { ...state(k), status: 'pass' };
    const r = await panel('closeAsVerified', {}, k, TECH);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/couldn't confirm this work item's verification record/);
    expect(statusCategory(k)).not.toBe('done');
  }, scaled(60000));

  it('"Close as verified" needs Transition work items, and never transitions for someone without it', async () => {
    const issue = await judgedIssue('CRT', 8, { confidence: 95 });
    const k = issue.key;
    expect(state(k).status).toBe('pass');
    world.jira.deny(TECH, 'TRANSITION_ISSUES');
    expect(await panel('closeAsVerified', {}, k, TECH)).toEqual({ ok: false, error: "You don't have permission to move this work item to Done. It needs the Transition work items permission." });
    expect(statusCategory(k)).not.toBe('done');
    // Someone who may transition it closes it; a second click answers "already done".
    expect(await panel('closeAsVerified', {}, k, REVIEWER)).toEqual({ ok: true });
    expect(statusCategory(k)).toBe('done');
    expect(await panel('closeAsVerified', {}, k, REVIEWER)).toEqual({ ok: true, alreadyDone: true });
    await drain();
  }, scaled(60000));
});
