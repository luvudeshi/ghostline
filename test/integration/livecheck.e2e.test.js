/**
 * E2E: live-check work items (tools/live-check, label `ghostline-livecheck`) run through the real
 * pipeline (baseline, verdict, Done gate, review) but never show up anywhere people browse: review
 * queue (resolver + Rovo), audits, the dashboard gadget, the recurrence photo index, Teamwork Graph
 * evidence and calibration.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, app, audit, rovo, gate, drain, invoke, state, photosFor, baselinedIssue, uploadAfter, withNoUser, SAFE_SEEDS, REPORTER, TECH, REVIEWER, DAY } = h;
const { LIVECHECK_LABEL } = await import('../../src/contracts.js');
const { listPhotoIndex } = await import('../../src/store/kvs.js');
const { indexClosedIssue } = await import('../../src/jobs/recurrenceSweep.js');

h.installLifecycle();

const indexedKeys = async (projectKey) => new Set((await listPhotoIndex(projectKey)).map((p) => p.issueKey));

describe('live-check work items stay out of what people see', () => {
  it('verified and gated like any item, but not indexed, queued for review, published or calibrated', async () => {
    const connected = await withNoUser(() => app.twgConnectionChange({ action: 'CREATED', connectionId: 'conn-lc', name: 'Ghostline' }));
    expect(connected.success).toBe(true);
    const marker = 'mklivecheck';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const [sr, sl] = [SAFE_SEEDS[2], SAFE_SEEDS[3]];
    const real = await baselinedIssue('LC', sr, { summary: `Cracked panel ${marker} real` });
    const lc = await baselinedIssue('LC', sl, { summary: `[livecheck t1] FAIL: Cracked panel ${marker}`, labels: [LIVECHECK_LABEL] });
    // Baseline works on the live-check item, but its BEFORE photo is not in the recurrence index.
    expect(state(lc.key).baseline.before.attachmentId).toBeTruthy();
    expect((await indexedKeys('LC')).has(lc.key)).toBe(false);
    expect((await indexedKeys('LC')).has(real.key)).toBe(true);

    for (const [issue, seed] of [
      [real, sr],
      [lc, sl],
    ]) {
      await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
      await drain();
      expect(state(issue.key).status).toBe('uncertain');
    }
    // Verification and the Done gate behave normally (the live-check tool relies on that).
    expect((await gate(lc.key)).result).toBe(false);
    expect((await indexedKeys('LC')).has(lc.key)).toBe(false);

    // Review queue: resolver and Rovo action list only the real item.
    expect((await audit('listReviewQueue', { projectKey: 'LC' })).map((q) => q.issueKey)).toEqual([real.key]);
    expect((await audit('listReviewQueue', {})).map((q) => q.issueKey)).not.toContain(lc.key);
    const rovoQueue = await rovo('list-review-queue', { projectKey: 'LC' });
    expect(JSON.stringify(rovoQueue)).toContain(real.key);
    expect(JSON.stringify(rovoQueue)).not.toContain(lc.key);

    // Teamwork Graph: only the real item's evidence is published.
    const published = JSON.stringify([...world.graph.objects.values()]);
    expect(published).toContain(real.key);
    expect(published).not.toContain(lc.key);

    // A review of the live-check item still settles it (and opens the gate), but never calibrates.
    expect(await audit('submitReview', { issueKey: lc.key, decision: 'approve', note: 'livecheck' })).toEqual({ ok: true, status: 'override_pass' });
    expect(await gate(lc.key)).toEqual({ result: true });
    expect((await audit('getCalibration', { projectKey: 'LC' })).total).toBe(0);
    expect(await audit('submitReview', { issueKey: real.key, decision: 'approve', note: 'ok on site' })).toEqual({ ok: true, status: 'override_pass' });
    const cal = await audit('getCalibration', { projectKey: 'LC' });
    expect(cal.total).toBe(1);
    expect(cal.recent.map((r) => r.issueKey)).toEqual([real.key]);
    expect(JSON.stringify([...world.graph.objects.values()])).not.toContain(lc.key);

    // Closing it as Done never adds it to the recurrence index either.
    expect(await indexClosedIssue({ issueKey: lc.key })).toMatchObject({ indexed: [], skipped: 'livecheck' });
    expect((await indexedKeys('LC')).has(lc.key)).toBe(false);
  }, scaled(90000));

  it('audit scans and the dashboard gadget leave Done live-check items out', async () => {
    const now = Date.now();
    const doneItem = async (i, extra = {}) => {
      const p = await photosFor(SAFE_SEEDS[40 + i]);
      const created = new Date(now - 30 * DAY + i * 3600e3).toISOString();
      return world.jira.createIssue({
        projectKey: 'LCA',
        summary: `Cracked panel ${i}`,
        reporter: REPORTER,
        assignee: TECH,
        status: 'done',
        created,
        resolutiondate: new Date(now - 5 * DAY + i * 3600e3).toISOString(),
        attachments: [
          { filename: `IMG_${4000 + i}.jpg`, bytes: p.before, created },
          { filename: `IMG_${5000 + i}.jpg`, bytes: p.afterFixed, author: TECH, created: new Date(now - 6 * DAY + i * 3600e3).toISOString() },
        ],
        comments: [{ author: TECH, text: 'Replaced the cracked panel.', created: new Date(now - 6 * DAY + i * 3600e3).toISOString() }],
        ...extra,
      });
    };
    const a = await doneItem(0);
    const b = await doneItem(1, { labels: ['facilities'] }); // other labels: still audited
    const lc = await doneItem(2, { labels: ['facilities', LIVECHECK_LABEL] });
    world.jira.events.length = 0; // historical data: no live triggers

    const started = await audit('startAudit', { projectKey: 'LCA', days: 30 });
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ total: 2, eligible: 2 });
    expect(world.queue.flatMap((q) => q.body.issueKeys).sort()).toEqual([a.key, b.key].sort());
    await drain();
    const report = await audit('getAuditReport', { projectKey: 'LCA' });
    expect(report.items.map((i) => i.issueKey).sort()).toEqual([a.key, b.key].sort());
    expect((await indexedKeys('LCA')).has(lc.key)).toBe(false);

    const rate = await invoke(app.gadgetResolver, 'getFixRate', { projectKey: 'LCA', days: 90 }, { accountId: REVIEWER, moduleKey: 'ghostline-fix-rate-gadget' });
    expect(rate.error).toBeUndefined();
    expect(rate.reported).toMatchObject({ done: 2, active: 2 });
    expect(rate.verified).toMatchObject({ judged: 2 });
    expect(JSON.stringify(rate)).not.toContain(lc.key);
  }, scaled(120000));
});
