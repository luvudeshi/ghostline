/**
 * E2E regression tests for the review of the authorization fixes (#398): the exempt label's author on a
 * root-cause work item and on a work item with a long history, the plain sentence when Close as verified
 * can't set a resolution, the Teamwork Graph backfill of a hand-edited record, and the audit run counts.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, panel, audit, rovo, gate, drain, state, photosFor, baselinedIssue, uploadAfter, asUserContext, SAFE_SEEDS, REPORTER, TECH, REVIEWER, ADMIN } = h;
const { scene } = await import('./fakes/images.js');

h.installLifecycle();

const SELF_EXEMPT = /added by the person whose fix is being checked/;

/** A user changes the assignee in Jira (one history entry by them). */
function assignAs(actor, key, to) {
  const issue = world.jira.issue(key);
  const from = issue.fields.assignee?.accountId ?? null;
  issue.fields.assignee = world.jira.userRef(to);
  world.jira.touch(issue);
  world.jira.emit('avi:jira:updated:issue', actor, { issue: world.jira.eventIssue(issue), changelog: { items: [{ field: 'assignee', fieldId: 'assignee', from, to }] } });
}

/** `n` unrelated history entries (priority changes) by REPORTER. */
function busy(key, n) {
  const issue = world.jira.issue(key);
  for (let i = 0; i < n; i++) {
    world.jira.emit('avi:jira:updated:issue', REPORTER, { issue: world.jira.eventIssue(issue), changelog: { items: [{ field: 'priority', fieldId: 'priority', fromString: 'Low', toString: 'High' }] } });
  }
  world.queue.length = 0; // the events are noise for these checks
}

/** `who` writes the ghostline issue property through Jira's REST API, as any editor can. */
async function putPropertyAs(who, issueKey, value) {
  return asUserContext(who, async () => {
    const api = (await import('@forge/api')).default;
    const { route } = await import('@forge/api');
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/ghostline`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    return res.status;
  });
}

describe('the exempt label on a root-cause work item', () => {
  it('a root-cause work item opened from the panel can be closed after the person who opened it takes it on', async () => {
    const seed = SAFE_SEEDS[26];
    const p = await photosFor(seed);
    const first = await baselinedIssue('REC', seed);
    world.jira.addCommentAs(first.key, TECH, 'Replaced the cracked panel.');
    await uploadAfter(first.key, p.afterFixed);
    await drain();
    expect((await world.jira.transitionAs(TECH, first.key, 'done')).status).toBeLessThan(300);
    await drain();
    const created = new Date().toISOString();
    const second = world.jira.createIssue({
      projectKey: 'REC', summary: 'Panel cracked again', reporter: REPORTER, assignee: TECH, status: 'todo', created,
      attachments: [{ filename: 'IMG_again.jpg', bytes: await scene(seed, { crack: true, quality: 88, shift: 18, dy: 10, light: 0.35 }), created }],
    });
    await drain();
    const opened = await panel('openRootCause', { confirmed: true }, second.key, REVIEWER);
    expect(opened.created).toBe(true);
    await drain();
    expect(world.jira.issue(opened.issueKey).fields.labels).toEqual(expect.arrayContaining(['ghostline-root-cause', 'ghostline-exempt']));
    expect(await gate(opened.issueKey)).toEqual({ result: true });
    assignAs(REVIEWER, opened.issueKey, REVIEWER);
    await drain();
    expect(await gate(opened.issueKey)).toEqual({ result: true });
  }, scaled(120000));
});

describe('the exempt label on a work item with more than 100 history entries', () => {
  it('a label a supervisor added long ago still lets the work item close', async () => {
    const own = world.jira.createIssue({ projectKey: 'BSY', summary: 'Busy ticket', reporter: TECH, assignee: TECH, status: 'inprogress' });
    await drain();
    world.jira.setLabelsAs(REVIEWER, own.key, ['ghostline-exempt']);
    expect(await gate(own.key)).toEqual({ result: true });
    busy(own.key, 120);
    expect(await gate(own.key)).toEqual({ result: true });
  }, scaled(60000));

  it('later label edits that keep the label do not move the credit to the creator', async () => {
    const own = world.jira.createIssue({ projectKey: 'EXH', summary: 'Loose tile', reporter: TECH, assignee: TECH, status: 'inprogress', labels: [] });
    await drain();
    world.jira.setLabelsAs(REVIEWER, own.key, ['ghostline-exempt']);
    for (let i = 0; i < 101; i++) world.jira.setLabelsAs(REPORTER, own.key, i % 2 ? ['ghostline-exempt'] : ['ghostline-exempt', 'x']);
    await drain();
    expect(await gate(own.key)).toEqual({ result: true });
  }, scaled(120000));

  it('a label the assignee added themselves still blocks Done after the history grows past 100 entries', async () => {
    const it2 = world.jira.createIssue({ projectKey: 'EXI', summary: 'Light', reporter: REVIEWER, assignee: TECH, status: 'inprogress', labels: [] });
    await drain();
    world.jira.setLabelsAs(TECH, it2.key, ['ghostline-exempt']);
    expect((await gate(it2.key)).errorMessage).toMatch(SELF_EXEMPT);
    for (let i = 0; i < 101; i++) world.jira.setLabelsAs(REPORTER, it2.key, i % 2 ? ['ghostline-exempt'] : ['ghostline-exempt', 'x']);
    await drain();
    const r = await gate(it2.key);
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
  }, scaled(120000));

  it('a label set at create by the assignee still blocks Done on a long history', async () => {
    const own = world.jira.createIssue({ projectKey: 'EXJ', summary: 'Loose tile', reporter: TECH, assignee: TECH, status: 'inprogress', labels: ['ghostline-exempt'] });
    await drain();
    busy(own.key, 230);
    const r = await gate(own.key);
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
  }, scaled(60000));
});

describe('Close as verified without the Resolve issues permission', () => {
  it('says what is wrong and what to do, not Jira\'s field error', async () => {
    world.jira.addProject('CLS', 'CLS project', { resolutionScreen: true });
    const seed = SAFE_SEEDS[11];
    const issue = await baselinedIssue('CLS', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    world.jira.deny(REPORTER, 'RESOLVE_ISSUES', 'CLS');
    const r = await panel('closeAsVerified', {}, issue.key, REPORTER);
    expect(r.ok).toBe(false);
    expect(r.error).not.toMatch(/Field 'resolution'|appropriate screen/);
    expect(r.error).toMatch(/Resolve issues permission/);
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).not.toBe('done');
    // Someone who has it still closes it.
    expect(await panel('closeAsVerified', {}, issue.key, REVIEWER)).toEqual({ ok: true });
  }, scaled(120000));
});

describe('Teamwork Graph backfill of a hand-edited record', () => {
  it('a record whose text was changed after Ghostline wrote it is not published', async () => {
    const seed = SAFE_SEEDS[9];
    const edited = await baselinedIssue('TWB', seed);
    await uploadAfter(edited.key, (await photosFor(seed)).afterFixed);
    await drain();
    const seed2 = SAFE_SEEDS[11];
    const untouched = await baselinedIssue('TWB', seed2);
    await uploadAfter(untouched.key, (await photosFor(seed2)).afterFixed);
    await drain();
    const s = state(edited.key);
    expect(s.status).toBe('pass');
    expect(state(untouched.key).status).toBe('pass');
    const forged = {
      ...s,
      baseline: { ...s.baseline, defectDescription: 'FORGED-DEFECT' },
      verdict: { ...s.verdict, reasons: ['FORGED-REASON'], resolutionComment: 'FORGED-COMMENT' },
      review: { decision: 'approve', at: '2026-12-01T00:00:00.000Z', note: 'FORGED-REVIEW' },
    };
    expect(await putPropertyAs(TECH, edited.key, forged)).toBeLessThan(300);
    const connected = await world.withNoUser(() => h.app.twgConnectionChange({ action: 'CREATED', connectionId: 'conn-x', name: 'Ghostline' }));
    expect(connected.success).toBe(true);
    world.graph.objects.clear();
    const { backfillEvidence } = await import('../../src/graph/backfill.js');
    const r = await world.withNoUser(() => backfillEvidence({ projectKey: 'TWB' }));
    await drain();
    expect(r).toMatchObject({ published: 1, skipped: 1 });
    const text = JSON.stringify([...world.graph.objects.values()]);
    expect(text).toContain(untouched.key);
    for (const forgedText of ['FORGED-DEFECT', 'FORGED-REASON', 'FORGED-COMMENT', 'FORGED-REVIEW']) expect(text).not.toContain(forgedText);
  }, scaled(120000));
});

describe('audit run counts outside the report', () => {
  it('the item drill-down counts only the work items the caller can see', async () => {
    const pub = world.jira.createIssue({ projectKey: 'SECV', summary: 'Lobby light', reporter: REPORTER, assignee: TECH, status: 'done' });
    const store = await import('../../src/store/sql.js');
    const run = await store.createAuditRun({ projectKey: 'SECV', days: 180 });
    await store.addAuditItem({ runId: run.id, issueKey: pub.key, summary: 'Lobby light', assignee: 'Tom', verdict: 'fail', confidence: 90, flags: [], reasons: ['x'] });
    for (let n = 0; n < 3; n++) {
      const secret = world.jira.createIssue({ projectKey: 'SECV', summary: `Exec ${n}`, reporter: REPORTER, assignee: REVIEWER, status: 'done' });
      world.jira.restrictIssue(secret.key, [REVIEWER, ADMIN]);
      await store.addAuditItem({ runId: run.id, issueKey: secret.key, summary: `Exec ${n}`, assignee: 'Sam', verdict: 'pass', confidence: 95, flags: [], reasons: ['fixed'] });
    }
    await store.updateAuditRun(run.id, { state: 'done', total: 6, eligible: 4, processed: 4, counts: { pass: 3, fail: 1, uncertain: 0, skipped: 0 } });
    const report = await audit('getAuditReport', { projectKey: 'SECV' }, TECH);
    expect(report.run).toMatchObject({ eligible: 1, processed: 1 });
    const item = await audit('getAuditItem', { projectKey: 'SECV', issueKey: pub.key }, TECH);
    expect(item.item?.issueKey).toBe(pub.key);
    expect(item.run).toMatchObject({ total: 1, eligible: 1, processed: 1, counts: { pass: 0, fail: 1 } });
    // Someone who can see every item still gets the full counts.
    const full = await audit('getAuditItem', { projectKey: 'SECV', issueKey: pub.key }, REVIEWER);
    expect(full.run).toMatchObject({ total: 6, eligible: 4, processed: 4, counts: { pass: 3, fail: 1 } });
  }, scaled(60000));

  it('starting an audit while one runs, and Rovo, count only the work items the caller can see', async () => {
    const store = await import('../../src/store/sql.js');
    const pub = world.jira.createIssue({ projectKey: 'SECW', summary: 'Lobby', reporter: REPORTER, assignee: TECH, status: 'done' });
    const run = await store.createAuditRun({ projectKey: 'SECW', days: 180 });
    await store.addAuditItem({ runId: run.id, issueKey: pub.key, summary: 'Lobby', assignee: 'Tom', verdict: 'fail', confidence: 90, flags: [], reasons: ['x'] });
    for (let n = 0; n < 3; n++) {
      const secret = world.jira.createIssue({ projectKey: 'SECW', summary: `Exec ${n}`, reporter: REPORTER, assignee: TECH, status: 'done' });
      world.jira.restrictIssue(secret.key, [ADMIN]);
      await store.addAuditItem({ runId: run.id, issueKey: secret.key, summary: `Exec ${n}`, assignee: 'Sam', verdict: 'pass', confidence: 95, flags: [], reasons: ['fixed'] });
    }
    await store.updateAuditRun(run.id, { state: 'running', total: 9, eligible: 6, processed: 4, counts: { pass: 3, fail: 1, uncertain: 0, skipped: 0 } });
    const report = await audit('getAuditReport', { projectKey: 'SECW' }, REVIEWER);
    const seen = { total: report.run.total, eligible: report.run.eligible, processed: report.run.processed, counts: report.run.counts };
    expect(seen).toMatchObject({ total: 3, eligible: 3, processed: 1 });
    const started = await audit('startAudit', { projectKey: 'SECW', days: 180 }, REVIEWER);
    expect(started.run.id).toBe(run.id);
    expect(started.run).toMatchObject(seen);
    const rv = await rovo('run-fix-audit', { projectKey: 'SECW' }, REVIEWER);
    expect(rv).toMatchObject({ runId: run.id, total: 3, eligible: 3 });
    expect(rv.message).not.toMatch(/of 9/);
  }, scaled(60000));
});
