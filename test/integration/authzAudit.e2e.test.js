/**
 * E2E regression tests for the authorization audit (real handlers, fake Forge + Jira + Claude).
 * Each `it` pins one finding: something read or done as the app that the calling user could not do.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, state, panel, photosFor, baselinedIssue, fileIssue, uploadAfter, gate, asUserContext, SAFE_SEEDS, TECH, REVIEWER, REPORTER, ADMIN } = h;

h.installLifecycle();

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

describe('authorization: the stored record is user-writable', () => {
  it('a BEFORE photo id pointing at another project\'s attachment is never downloaded, analysed or drawn', async () => {
    const victim = await fileIssue('VIC', SAFE_SEEDS[3], { summary: 'Restricted room' });
    await drain();
    const victimAttId = String(world.jira.issue(victim.key).fields.attachment[0].id);
    world.jira.deny(TECH, 'BROWSE_PROJECTS', 'VIC');
    const atk = (await baselinedIssue('ATK', SAFE_SEEDS[5])).key;
    const ownBeforeId = String(state(atk).baseline.before.attachmentId);
    // TECH can edit ATK, so TECH can rewrite its record to name the attachment of VIC.
    const s = state(atk);
    const forged = { ...s, baseline: { ...s.baseline, before: { ...s.baseline.before, attachmentId: victimAttId, created: '2020-01-01T00:00:00.000Z' }, defectBox: null } };
    expect(await putPropertyAs(TECH, atk, forged)).toBeLessThan(300);

    const from = world.jira.requests.length;
    expect((await uploadAfter(atk, (await photosFor(SAFE_SEEDS[5])).afterFixed)).queued).toBe(true);
    await drain();
    // Nothing of VIC's photo was read: the job re-derived the baseline from ATK's own BEFORE photo.
    expect(world.jira.requests.slice(from).filter((r) => r.path.includes(`/${victimAttId}`))).toEqual([]);
    const after = state(atk);
    expect(String(after.baseline.before.attachmentId)).toBe(ownBeforeId);
    expect(after.baseline.before.created).not.toBe('2020-01-01T00:00:00.000Z');
    expect(after.status).toBe('pass');
  }, scaled(120000));
});

describe('authorization: closing as verified runs as the person who clicked', () => {
  it('Jira decides who may run the Done transition and set its resolution, not the app', async () => {
    world.jira.addProject('CLS', 'CLS project', { resolutionScreen: true });
    const seed = SAFE_SEEDS[11];
    const issue = await baselinedIssue('CLS', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    // REPORTER may transition work items but not resolve them.
    world.jira.deny(REPORTER, 'RESOLVE_ISSUES', 'CLS');
    const from = world.jira.requests.length;
    const refused = await panel('closeAsVerified', {}, issue.key, REPORTER);
    expect(refused.ok).toBe(false);
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).not.toBe('done');
    const posts = world.jira.requests.slice(from).filter((r) => r.method === 'POST' && r.path.endsWith('/transitions'));
    expect(posts.map((r) => [r.principal, r.accountId])).toEqual([['user', REPORTER]]);
    // Someone who may resolve it closes it, as themselves.
    expect(await panel('closeAsVerified', {}, issue.key, REVIEWER)).toEqual({ ok: true });
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).toBe('done');
    await drain();
  }, scaled(120000));
});

describe('authorization: the Done gate escape hatch', () => {
  it('an exempt label set when the work item was created counts as added by its creator', async () => {
    // The technician files their own repair ticket with the label already on it.
    const own = world.jira.createIssue({ projectKey: 'EXC', summary: 'Loose tile', reporter: TECH, assignee: TECH, status: 'inprogress', labels: ['ghostline-exempt'] });
    await drain();
    const blocked = await gate(own.key);
    expect(blocked.result).toBe(false);
    expect(blocked.errorMessage).toMatch(/added by the person whose fix is being checked/);
    // Filed by someone else with the label (e.g. a supervisor): the escape hatch still works.
    const filed = world.jira.createIssue({ projectKey: 'EXC', summary: 'Broken light', reporter: REVIEWER, assignee: TECH, status: 'inprogress', labels: ['ghostline-exempt'] });
    await drain();
    expect(await gate(filed.key)).toEqual({ result: true });
  }, scaled(60000));
});

describe('authorization: issue security levels', () => {
  it('the fix-rate gadget counts, names and quotes only the work items the caller can see', async () => {
    world.jira.addUser({ accountId: 'u-sam', displayName: 'Secret Sam' });
    const done = (summary, assignee) => world.jira.createIssue({ projectKey: 'GDG', summary, reporter: REPORTER, assignee, status: 'done' });
    const lobby = done('Lobby light', TECH);
    const vaultA = done('Vault door A', 'u-sam');
    const vaultB = done('Vault door B', 'u-sam');
    for (const v of [vaultA, vaultB]) {
      world.jira.issue(v.key).properties.ghostline = { status: 'fail', verdict: { verdict: 'fail', confidence: 90, reasons: ['still broken'], flags: [] } };
      world.jira.restrictIssue(v.key, [ADMIN]);
    }
    const store = await import('../../src/store/sql.js');
    const run = await store.createAuditRun({ projectKey: 'GDG', days: 180 });
    await store.updateAuditRun(run.id, { state: 'done' });
    const reused = { code: 'after_reused_from_other_issue', hard: true, detail: `Same photo as ${vaultA.key}` };
    await store.addAuditItem({ runId: run.id, issueKey: lobby.key, summary: 'Lobby light', assignee: 'Tom Technician', verdict: 'fail', confidence: 90, flags: [reused], reasons: ['reused'] });
    world.jira.reindex?.();
    const fixRate = (who) => h.invoke(h.app.gadgetResolver, 'getFixRate', { projectKey: 'GDG', days: 90 }, { accountId: who, moduleKey: 'ghostline-fix-rate-gadget', extensionType: 'jira:dashboardGadget' });

    const g = await fixRate(TECH);
    expect(g.error).toBeUndefined();
    expect(g.reported.done).toBe(1);
    expect(g.breakdown).toMatchObject({ broken: 1 });
    expect(g.offenders.map((o) => o.name)).not.toContain('Secret Sam');
    expect(g.worst.map((w) => w.reason)).toEqual(['Photo reused from another work item']);
    for (const hidden of [vaultA.key, vaultB.key, 'Secret Sam', 'Vault']) expect(JSON.stringify(g)).not.toContain(hidden);
    // Someone inside the security level sees all three.
    const full = await fixRate(ADMIN);
    expect(full.reported.done).toBe(3);
    expect(full.breakdown).toMatchObject({ broken: 3 });
    expect(full.worst.map((w) => w.reason)).toContain(`Photo reused from ${vaultA.key}`);
  }, scaled(60000));

  it('the audit report\'s run counts leave out work items the caller cannot see', async () => {
    const pub = world.jira.createIssue({ projectKey: 'SECV', summary: 'Lobby light', reporter: REPORTER, assignee: TECH, status: 'done' });
    const store = await import('../../src/store/sql.js');
    const run = await store.createAuditRun({ projectKey: 'SECV', days: 180 });
    await store.addAuditItem({ runId: run.id, issueKey: pub.key, summary: 'Lobby light', assignee: 'Tom Technician', verdict: 'fail', confidence: 90, flags: [], reasons: ['still broken'] });
    for (let n = 0; n < 3; n++) {
      const secret = world.jira.createIssue({ projectKey: 'SECV', summary: `Exec suite ${n}`, reporter: REPORTER, assignee: REVIEWER, status: 'done' });
      world.jira.restrictIssue(secret.key, [REVIEWER, ADMIN]);
      await store.addAuditItem({ runId: run.id, issueKey: secret.key, summary: `Exec suite ${n}`, assignee: 'Secret Sam', verdict: 'pass', confidence: 95, flags: [], reasons: ['fixed'] });
    }
    await store.updateAuditRun(run.id, { state: 'done', total: 6, eligible: 4, processed: 4, counts: { pass: 3, fail: 1, uncertain: 0, skipped: 0 } });

    const report = await audit('getAuditReport', { projectKey: 'SECV' }, TECH);
    expect(report.run).toMatchObject({ total: 1, eligible: 1, processed: 1, counts: { pass: 0, fail: 1, uncertain: 0, skipped: 0 } });
    const rovo = await h.rovo('get-audit-report', { projectKey: 'SECV' }, TECH);
    expect(rovo.run).toMatchObject({ total: 1, eligible: 1, processed: 1 });
    // Someone inside the security level gets the run as recorded.
    const full = await audit('getAuditReport', { projectKey: 'SECV' }, REVIEWER);
    expect(full.run).toMatchObject({ total: 6, eligible: 4, processed: 4, counts: { pass: 3, fail: 1 } });
  }, scaled(60000));

  it('the panel\'s sample tour lists only sample work items the caller can see', async () => {
    const sample = (n) =>
      world.jira.createIssue({ projectKey: 'SMP', summary: `Sample ${n}`, reporter: REPORTER, assignee: TECH, status: 'todo', labels: ['ghostline-sample', `ghostline-sample-live-0${n}`] });
    const first = sample(1);
    const hidden = sample(2);
    world.jira.restrictIssue(hidden.key, [REVIEWER]);
    world.jira.reindex?.();
    expect(await panel('sampleSiblings', {}, first.key, TECH)).toEqual({ projectKey: 'SMP', samples: [{ caseId: 'live-01', issueKey: first.key }] });
    const all = await panel('sampleSiblings', {}, first.key, REVIEWER);
    expect(all.samples.map((s) => s.issueKey)).toEqual([first.key, hidden.key]);
    await drain();
  }, scaled(60000));
});
