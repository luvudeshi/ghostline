/**
 * E2E: an audit that is still making progress counts as running however long ago it started. A 150+
 * work item audit takes longer than RUN_REUSE_MS (20 min) at 4 events at a time, and "Run audit"
 * (the page shows it while a freshly opened page has not yet seen the run move) or the Rovo / MCP
 * run-fix-audit action used to start a second, parallel run of the same project then: every work item
 * verified twice (twice the AI spend) and the first run's results hidden behind the new, empty report.
 * A run that has recorded nothing for RUN_REUSE_MS is still treated as dead and can be replaced.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, rovo, drain, photosFor, withNoUser, CONSUMERS, SAFE_SEEDS, REPORTER, TECH, DAY } = h;
const { RUN_REUSE_MS } = await import('../../src/jobs/audit.js');
// The Audit page's own rule for "this run has stalled, offer Run the audit again".
const { isRunStalled, RUN_STALL_MS } = await import('../../static/audit/src/lib/report.js');

h.installLifecycle();

const MIN = 60 * 1000;

async function closedIssues(projectKey, n) {
  const now = Date.now();
  const created = new Date(now - 20 * DAY).toISOString();
  for (let i = 0; i < n; i++) {
    const p = await photosFor(SAFE_SEEDS[i]);
    world.jira.createIssue({
      projectKey,
      summary: `Cracked panel ${i}`,
      reporter: REPORTER,
      assignee: TECH,
      status: 'done',
      created,
      resolutiondate: new Date(now - 10 * DAY).toISOString(),
      attachments: [
        { filename: `IMG_${7000 + i}.jpg`, bytes: p.before, created },
        { filename: `IMG_${7100 + i}.jpg`, bytes: p.afterFixed, author: TECH, created: new Date(now - 11 * DAY).toISOString() },
      ],
    });
  }
  world.jira.events.length = 0; // historical data: no live triggers
}

/** Moves the run's start time back (the fake SQL row), as if it had been running that long. */
function ageRun(runId, ms) {
  const row = world.sql.table('audit_runs').rows.find((r) => r.id === runId);
  row.started_at = new Date(Date.parse(row.started_at) - ms).toISOString();
}

/** Moves every recorded work item of the run back in time (nothing recorded for that long). */
function ageItems(runId, ms) {
  for (const row of world.sql.table('audit_items').rows.filter((r) => r.run_id === runId)) {
    row.created_at = new Date(Date.parse(row.created_at) - ms).toISOString();
  }
}

const deliverOne = async () => {
  const i = world.queue.findIndex((j) => j.queueKey === 'ghostline-audit');
  const [job] = world.queue.splice(i, 1);
  return withNoUser(() => CONSUMERS['ghostline-audit']({ body: job.body, queueName: job.queueKey, jobId: job.jobId, retryContext: { retryCount: 0 } }));
};
const auditEvents = () => world.queue.filter((j) => j.queueKey === 'ghostline-audit').length;

describe('a long audit that is still making progress', () => {
  it('L1. "Run audit" 25 minutes into a run that is still recording work items returns that run (no parallel run)', async () => {
    await closedIssues('LNG', 3);
    const { run } = await audit('startAudit', { projectKey: 'LNG', days: 180 });
    expect(run).toMatchObject({ state: 'running', eligible: 3 });
    expect(auditEvents()).toBe(3);
    await deliverOne(); // one work item recorded just now
    ageRun(run.id, RUN_REUSE_MS + 5 * MIN);

    const again = await audit('startAudit', { projectKey: 'LNG', days: 180 });
    expect(again.run?.id).toBe(run.id);
    expect(auditEvents()).toBe(2); // nothing new queued
    // The Rovo / MCP action reuses it too.
    const viaRovo = await rovo('run-fix-audit', { projectKey: 'LNG', days: 180 });
    expect(JSON.stringify(viaRovo)).toContain(run.id);
    expect(auditEvents()).toBe(2);

    await drain();
    const report = await audit('getAuditReport', { projectKey: 'LNG' });
    expect(report.run).toMatchObject({ id: run.id, state: 'done', processed: 3 });
  }, scaled(90000));

  it('L2. a run that has recorded nothing for RUN_REUSE_MS is replaced by a new one', async () => {
    await closedIssues('LND', 2);
    const { run } = await audit('startAudit', { projectKey: 'LND', days: 180 });
    await deliverOne();
    ageRun(run.id, RUN_REUSE_MS + 10 * MIN);
    ageItems(run.id, RUN_REUSE_MS + 5 * MIN);
    world.queue.length = 0; // the dead run's last event is gone

    const fresh = await audit('startAudit', { projectKey: 'LND', days: 180 });
    expect(fresh.run?.id).toBeDefined();
    expect(fresh.run.id).not.toBe(run.id);
    await drain();
  }, scaled(90000));

  // #356: the page used to call a run stalled 20 minutes after it STARTED and offer "Run the audit again",
  // while startAudit kept answering with that run until its newest work item was 20 minutes old. Run audit
  // then did nothing and blanked the partial results. Both sides now go by the same time.
  it('L3. the Audit page offers "Run the audit again" exactly when startAudit would start a new run', async () => {
    expect(RUN_STALL_MS).toBe(RUN_REUSE_MS);
    await closedIssues('LNS', 3);
    const { run } = await audit('startAudit', { projectKey: 'LNS', days: 180 });
    await deliverOne(); // one work item recorded, then the queue consumer dies
    world.queue.length = 0;
    ageRun(run.id, RUN_REUSE_MS + 30 * MIN); // started 50 minutes ago

    // The last work item was recorded 10 minutes ago. A page opened now has never seen the run move.
    ageItems(run.id, 10 * MIN);
    let report = await audit('getAuditReport', { projectKey: 'LNS' });
    expect(report.run).toMatchObject({ id: run.id, state: 'running' });
    expect(Date.now() - Date.parse(report.run.lastItemAt)).toBeLessThan(RUN_REUSE_MS);
    expect(report.items).toHaveLength(1);
    expect(isRunStalled(report.run, 0, Date.now())).toBe(false); // so "Run audit" stays off
    // And the backend agrees: the same run comes back, with the time the page needs to keep saying so.
    const same = await audit('startAudit', { projectKey: 'LNS', days: 30 });
    expect(same.run).toMatchObject({ id: run.id, days: 180, lastItemAt: report.run.lastItemAt });
    expect(isRunStalled(same.run, 0, Date.now())).toBe(false);
    expect(auditEvents()).toBe(0); // nothing queued

    // 15 minutes later nothing has been recorded for 25 minutes: the page offers Run again, and it works.
    ageItems(run.id, 15 * MIN);
    report = await audit('getAuditReport', { projectKey: 'LNS' });
    expect(report.run.id).toBe(run.id);
    expect(isRunStalled(report.run, 0, Date.now())).toBe(true);
    const fresh = await audit('startAudit', { projectKey: 'LNS', days: 180 });
    expect(fresh.run.id).not.toBe(run.id);
    expect(fresh.run.lastItemAt).toBeUndefined();
    await drain();
  }, scaled(90000));

  it('L4. a young run, a finished run and a long run with nothing recorded carry no lastItemAt', async () => {
    await closedIssues('LNY', 2);
    const { run } = await audit('startAudit', { projectKey: 'LNY', days: 180 });
    await deliverOne();
    // Young: active by its start time alone, so the last work item is not read.
    let report = await audit('getAuditReport', { projectKey: 'LNY' });
    expect(report.run).toMatchObject({ id: run.id, state: 'running' });
    expect(report.run).not.toHaveProperty('lastItemAt');
    await drain();
    report = await audit('getAuditReport', { projectKey: 'LNY' });
    expect(report.run.state).toBe('done');
    expect(report.run).not.toHaveProperty('lastItemAt');

    // A long run that never recorded a work item: stalled on the page, and startAudit replaces it.
    await closedIssues('LNE', 2);
    const empty = await audit('startAudit', { projectKey: 'LNE', days: 180 });
    world.queue.length = 0;
    ageRun(empty.run.id, RUN_REUSE_MS + 5 * MIN);
    report = await audit('getAuditReport', { projectKey: 'LNE' });
    expect(report.run).toMatchObject({ id: empty.run.id, state: 'running' });
    expect(report.run).not.toHaveProperty('lastItemAt');
    expect(isRunStalled(report.run, 0, Date.now())).toBe(true);
    const fresh = await audit('startAudit', { projectKey: 'LNE', days: 180 });
    expect(fresh.run.id).not.toBe(empty.run.id);
    await drain();
  }, scaled(90000));
});
