/**
 * E2E: the Rovo / MCP action `decide-review` (src/rovo/actions.js -> applyReview in
 * src/resolvers/audit.js) on verdicts produced by the real pipeline. Separation of duties is
 * enforced server-side: reviewer authority (Administer Projects), no decision on your own fix (no
 * Jira admin exception for an agent), only records the app wrote (state seal), only Needs review
 * items, and an agent never overturns a reviewer's decision. "Your own fix" includes an after photo
 * you captured in the panel, which Jira files under the app's name (#338).
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, rovo, audit, drain, gate, state, photosFor, baselinedIssue, uploadAfter, asUserContext, app, SAFE_SEEDS, REPORTER, TECH, REVIEWER, ADMIN, DAY } = h;
const { APP_ACCOUNT_ID } = await import('./fakes/jira.js');

h.installLifecycle();

const decide = (issueKey, decision, accountId = REVIEWER, note) => rovo('decide-review', { issueKey, decision, ...(note ? { note } : {}) }, accountId);
const reviewRows = (issueKey) => world.sql.tables.get('review_decisions')?.rows.filter((r) => r.issue_key === issueKey) ?? [];

/** A live work item whose AFTER photo (uploaded by TECH, the assignee) came back Needs review. */
async function uncertainIssue(projectKey, seedIdx) {
  const seed = SAFE_SEEDS[seedIdx];
  const marker = `mkdec${seedIdx}${projectKey.toLowerCase()}`;
  world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
  const issue = await baselinedIssue(projectKey, seed, { summary: `Cracked panel ${marker}` });
  await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
  await drain();
  expect(state(issue.key).status).toBe('uncertain');
  return issue;
}

describe('Rovo decide-review e2e', () => {
  it('D1. refusals change nothing; a project admin approves; repeats are idempotent; an agent never overturns', async () => {
    const issue = await uncertainIssue('DEC', 9);
    const k = issue.key;
    const before = state(k);
    const comments = world.jira.comments(k).length;
    const unchanged = () => {
      expect(state(k)).toEqual(before);
      expect(world.jira.comments(k)).toHaveLength(comments);
      expect(reviewRows(k)).toHaveLength(0);
    };

    // Not a reviewer: no Administer Projects, not a Jira admin.
    world.jira.deny(REPORTER, 'ADMINISTER_PROJECTS');
    let r = await decide(k, 'approve', REPORTER);
    expect(r.error).toMatch(/reviews need the Administer Projects permission/);
    unchanged();

    // The assignee who took the after photo, even with Administer Projects.
    r = await decide(k, 'approve', TECH);
    expect(r.error).toMatch(/can't review your own fix/);
    unchanged();

    // A Jira admin may self-review in the Audit page, but never through an agent.
    world.jira.issue(k).fields.assignee = world.jira.userRef(ADMIN);
    r = await decide(k, 'approve', ADMIN);
    expect(r.error).toMatch(/can't review your own fix/);
    unchanged();
    world.jira.issue(k).fields.assignee = world.jira.userRef(TECH);

    // Bad input and a missing principal (never falls back to the app identity).
    expect((await decide(k, 'maybe')).error).toBe("decision must be 'approve' or 'reject'.");
    const anon = await asUserContext(REVIEWER, () => app.rovoActions({ issueKey: k, decision: 'approve', reviewerAccountId: REVIEWER }, { moduleKey: 'decide-review' }));
    expect(anon.error).toBe("Ghostline couldn't tell who is reviewing, so nothing was changed. Sign in as the reviewer and try again.");
    unchanged();

    // A project admin approves ("Approved" in any case is accepted).
    r = await decide(k, 'Approved', REVIEWER, 'Checked the panel on site.');
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ issueKey: k, status: 'override_pass', gateOpen: true, decision: 'approve', alreadyDecided: false, review: { decision: 'approve', note: 'Checked the panel on site.' } });
    expect(r.message).toBe('Fix approved by reviewer. Done is allowed.');
    const lines = r.summary.split('\n');
    expect(lines[0]).toBe(`${k} "Cracked panel mkdec9dec": Fix approved by reviewer. Done is allowed.`);
    expect(lines[1]).toBe('Reviewer note: "Checked the panel on site.".');
    expect(lines[2]).toMatch(/^Before the review, Ghostline's verdict was Needs review \(unsure, 55%\)\./);
    expect(lines.at(-1)).toMatch(/^Next: /);
    expect(lines.length).toBeLessThanOrEqual(5);
    expect(r.links).toEqual({ [k]: `https://fake-site.atlassian.net/browse/${k}` });
    expect(r.untrustedFields).toEqual(expect.arrayContaining(['title', 'review.note']));
    expect(r).not.toHaveProperty('priorStatus');
    expect(state(k)).toMatchObject({ status: 'override_pass', review: { decision: 'approve' } });
    // #128: the issue property never carries account IDs; who reviewed lives only in the SQL review log.
    expect(state(k).review).not.toHaveProperty('reviewerAccountId');
    expect(world.jira.commentTexts(k).at(-1)).toMatch(/^Ghostline review: Fix approved\. Done is allowed\./);
    expect(reviewRows(k)).toHaveLength(1);
    expect(await gate(k)).toEqual({ result: true });

    // Retrying the same decision changes nothing; the opposite decision is refused for an agent.
    const again = await decide(k, 'approve', REVIEWER);
    expect(again).toMatchObject({ status: 'override_pass', alreadyDecided: true });
    expect(again.summary.split('\n')[0]).toMatch(/a reviewer already approved this fix; nothing changed\.$/);
    const flip = await decide(k, 'reject', ADMIN);
    expect(flip.error).toMatch(/An agent can't overturn a reviewer's decision/);
    expect(state(k).status).toBe('override_pass');
    expect(reviewRows(k)).toHaveLength(1);
  }, scaled(90000));

  it('D2. only Needs review items, only records Ghostline wrote (state seal), only work items the caller can see', async () => {
    const seed = SAFE_SEEDS[10];
    const passed = await baselinedIssue('DES', seed);
    await uploadAfter(passed.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(passed.key).status).toBe('pass');
    let r = await decide(passed.key, 'reject');
    expect(r.error).toMatch(/is not waiting for review \(its result is Verified\)/);

    // An editor rewrites the property to look like a review item (PUT .../properties/ghostline).
    world.jira.issue(passed.key).properties.ghostline = { ...state(passed.key), status: 'uncertain' };
    r = await decide(passed.key, 'approve');
    expect(r.error).toMatch(/changed outside Ghostline/);
    expect(state(passed.key).status).toBe('uncertain'); // still the forged value: nothing was written
    expect(reviewRows(passed.key)).toHaveLength(0);

    const hidden = await uncertainIssue('DES', 11);
    world.jira.restrictIssue(hidden.key, [TECH, ADMIN]);
    r = await decide(hidden.key, 'approve', REVIEWER);
    expect(r.error).toMatch(/not found or you do not have permission/);
    expect(state(hidden.key).status).toBe('uncertain');
  }, scaled(90000));

  it('D3. an audited Done work item that needs review: list-review-queue -> decide-review reject -> audit row and comment updated', async () => {
    const seed = SAFE_SEEDS[12];
    const p = await photosFor(seed);
    const marker = 'mkdecaudit';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 50 } });
    const now = Date.now();
    const created = new Date(now - 20 * DAY).toISOString();
    const issue = world.jira.createIssue({
      projectKey: 'DEA',
      summary: `Cracked panel ${marker}`,
      reporter: REPORTER,
      assignee: TECH,
      status: 'done',
      created,
      resolutiondate: new Date(now - 10 * DAY).toISOString(),
      attachments: [
        { filename: 'IMG_5000.jpg', bytes: p.before, created },
        { filename: 'IMG_5001.jpg', bytes: p.afterFixed, author: TECH, created: new Date(now - 11 * DAY).toISOString() },
      ],
    });
    world.jira.events.length = 0; // historical data: no live triggers
    expect((await audit('startAudit', { projectKey: 'DEA', days: 180 }, REVIEWER)).error).toBeUndefined();
    await drain();
    expect(state(issue.key).status).toBe('uncertain');

    const queue = await rovo('list-review-queue', { projectKey: 'DEA' });
    expect(queue.items.map((i) => i.issueKey)).toEqual([issue.key]);

    const r = await decide(issue.key, 'REJECT', REVIEWER, 'Crack still visible at the top edge');
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ status: 'override_fail', gateOpen: false, decision: 'reject' });
    // The work item is already Done: no "Done stays blocked" (the gate has nothing to block).
    expect(r.summary.split('\n')[0]).toBe(`${issue.key} "Cracked panel ${marker}": Fix rejected by reviewer. The work item is already closed: reopen it so the work is redone.`);
    expect(r.message).toBe('Fix rejected by reviewer. The work item is already closed: reopen it so the work is redone.');
    expect(r.closed).toBeUndefined();
    expect(r.summary).not.toMatch(/Done stays blocked|can be closed|evidence image is attached/);
    expect(world.jira.commentTexts(issue.key).at(-1)).toMatch(/^Ghostline review: Fix rejected\. The work item is already closed: reopen it so the work is redone\./);
    expect(world.jira.commentTexts(issue.key).at(-1)).toMatch(/Reviewer note: Crack still visible at the top edge/);
    expect(world.jira.issue(issue.key).fields.labels).toContain('ghostline-fail');
    const report = await audit('getAuditReport', { projectKey: 'DEA' }, REVIEWER);
    const item = report.items.find((i) => i.issueKey === issue.key);
    expect(item).toMatchObject({ verdict: 'fail', override: true }); // stored as override_fail
    expect(item.reasons[0]).toBe('Reviewer rejected this fix: "Crack still visible at the top edge"');
    expect((await rovo('list-review-queue', { projectKey: 'DEA' })).count).toBe(0);
  }, scaled(90000));

  it('D4. whoever captured the after photo in the panel cannot review it, though Jira names the app as its author (#338)', async () => {
    const refusal = "You can't review your own fix: you are its assignee or you took its after photo. Ask another reviewer to approve or reject it.";
    const afterPhoto = (key) => world.jira.issue(key).fields.attachment.find((a) => a.filename.startsWith('ghostline-after-'));
    const captures = (key) => [...world.kvs.store.keys()].filter((x) => x.startsWith(`capturer:${world.jira.issue(key).id}:`));

    // The technician captured the after photo in the panel, and someone else is the assignee:
    // nothing in Jira says whose photo it is.
    const issue = await uncertainIssue('DEP', 13);
    const k = issue.key;
    world.jira.issue(k).fields.assignee = world.jira.userRef(REPORTER);
    expect(afterPhoto(k).author.accountId).toBe(APP_ACCOUNT_ID);
    const before = state(k);
    const unchanged = () => {
      expect(state(k)).toEqual(before);
      expect(reviewRows(k)).toHaveLength(0);
    };

    // Refused through the agent and in the Audit page, with what to do instead.
    let r = await decide(k, 'approve', TECH);
    expect(r.error).toBe(refusal);
    unchanged();
    r = await audit('submitReview', { issueKey: k, decision: 'approve', note: 'Looks fine to me.' }, TECH);
    expect(r.error).toBe(refusal);
    expect(r.ok).toBeUndefined();
    unchanged();
    expect((await decide(k, 'reject', TECH)).error).toBe(refusal);
    unchanged();

    // Who captured it is kept once, in app-only storage, under the work item's id (a move to another
    // project changes the key, never the id) and the photo's own file name. The work item's property,
    // which anyone who can see the work item can read, still names nobody (#128).
    expect(captures(k)).toEqual([`capturer:${issue.id}:${afterPhoto(k).filename}`]);
    expect(await world.kvs.get(captures(k)[0])).toEqual({ by: TECH, at: expect.any(String) });
    expect(JSON.stringify(state(k))).not.toContain(TECH);

    // Another reviewer decides it as before.
    r = await decide(k, 'approve', REVIEWER, 'Checked on site.');
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ status: 'override_pass', gateOpen: true });
    expect(reviewRows(k)).toHaveLength(1);

    // A Jira admin who captured the photo: never through an agent; the Audit page keeps the same
    // exception it has for an assignee who is a Jira admin.
    const marker = 'mkdec14dep';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const own = await baselinedIssue('DEP', SAFE_SEEDS[14], { summary: `Cracked panel ${marker}` });
    world.jira.issue(own.key).fields.assignee = world.jira.userRef(REPORTER);
    await h.panel('uploadAfterPhoto', { base64: Buffer.from((await photosFor(SAFE_SEEDS[14])).afterFixed).toString('base64'), mimeType: 'image/jpeg', alignmentScore: 0.82, source: 'camera' }, own.key, ADMIN);
    await drain();
    expect(state(own.key).status).toBe('uncertain');
    expect(afterPhoto(own.key).author.accountId).toBe(APP_ACCOUNT_ID);
    expect((await decide(own.key, 'approve', ADMIN)).error).toBe(refusal);
    expect(state(own.key).status).toBe('uncertain');
    expect(await audit('submitReview', { issueKey: own.key, decision: 'approve', note: 'Admin sign-off.' }, ADMIN)).toEqual({ ok: true, status: 'override_pass' });

    // The capture record goes with its work item, and only with it.
    expect(captures(own.key)).toHaveLength(1);
    await app.onIssueDeleted({ eventType: 'avi:jira:deleted:issue', issue: { id: issue.id, key: k, fields: { project: { key: 'DEP' } } } });
    expect(captures(k)).toEqual([]);
    expect(captures(own.key)).toHaveLength(1);
  }, scaled(120000));
});
