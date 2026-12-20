/**
 * E2E (#77): the estimated repeat visits shown under the audit headline and in the dashboard gadget come from the
 * same verdicts. A real retroactive audit runs over closed work items (fixed, still broken, and one the fake
 * Claude is unsure about); the audit page's own helpers (normalizeItem, computeHeadline) and the gadget's
 * getFixRate breakdown then feed each app's copy of estimateRepeatVisits. Both must say the same thing, and the
 * Needs review work item must never count.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, app, audit, invoke, drain, photosFor, SAFE_SEEDS, REPORTER, TECH, REVIEWER, DAY } = h;
const { normalizeItem, computeHeadline } = await import('../../static/audit/src/lib/report.js');
const auditImpact = await import('../../static/audit/src/lib/impact.js');
const gadgetImpact = await import('../../static/gadget/src/lib/impact.js');

h.installLifecycle();

const MARKER = 'mk77unsure';

/** A work item closed as Done 10 days ago with a before photo and the technician's after photo. */
async function closedItem(projectKey, i, seed, kind) {
  const p = await photosFor(seed);
  const now = Date.now();
  const created = new Date(now - 30 * DAY + i * 3600e3).toISOString();
  const fixedAt = new Date(now - 11 * DAY + i * 3600e3).toISOString();
  return world.jira.createIssue({
    projectKey,
    summary: kind === 'unsure' ? `Cracked panel ${MARKER}` : `Cracked panel ${i + 1}`,
    reporter: REPORTER,
    assignee: TECH,
    status: 'done',
    created,
    resolutiondate: new Date(now - 10 * DAY + i * 3600e3).toISOString(),
    attachments: [
      { filename: `IMG_${4000 + i}.jpg`, bytes: p.before, created },
      { filename: `IMG_${5000 + i}.jpg`, bytes: kind === 'broken' ? p.afterBroken : p.afterFixed, author: TECH, created: fixedAt },
    ],
    comments: [{ author: TECH, text: 'Replaced the cracked panel.', created: fixedAt }],
  });
}

async function runAudit(projectKey, kinds, seeds) {
  const keys = {};
  for (let i = 0; i < kinds.length; i++) keys[i] = (await closedItem(projectKey, i, seeds[i], kinds[i])).key;
  world.jira.events.length = 0; // historical data: no live triggers
  const started = await audit('startAudit', { projectKey, days: 90 });
  expect(started.error).toBeUndefined();
  await drain();
  const report = await audit('getAuditReport', { projectKey });
  expect(report.error).toBeUndefined();
  expect(report.run.state).toBe('done');
  const rate = await invoke(app.gadgetResolver, 'getFixRate', { projectKey, days: 90 }, { accountId: REVIEWER, moduleKey: 'ghostline-fix-rate-gadget' });
  expect(rate.error).toBeUndefined();
  return { keys, report, rate };
}

/** What AuditTab renders under the headline and what FixRateView renders under the claim. */
function bothSurfaces({ report, rate }) {
  const items = report.items.map(normalizeItem);
  const headline = computeHeadline({ run: report.run, items, summary: report.summary });
  const auditEstimate = auditImpact.estimateRepeatVisits({ stillBroken: headline.counts.fail });
  const gadgetEstimate = gadgetImpact.estimateRepeatVisits({ stillBroken: rate.breakdown?.broken || 0 });
  return { headline, auditEstimate, gadgetEstimate, auditLine: auditImpact.repeatVisitsCopy(auditEstimate), gadgetLine: gadgetImpact.repeatVisitsCopy(gadgetEstimate) };
}

describe('Estimated repeat visits e2e (audit run -> audit page headline and dashboard gadget)', () => {
  it('R1. 3 still broken and 1 needs review: both surfaces say an estimated 5 repeat visits from 3 still broken', async () => {
    world.claude.when(MARKER, { compare: { defectResolved: 'yes', resolvedConfidence: 50 } });
    const kinds = ['fixed', 'fixed', 'fixed', 'broken', 'broken', 'broken', 'unsure'];
    const run = await runAudit('RPV', kinds, SAFE_SEEDS.slice(32, 39));
    const verdicts = Object.fromEntries(run.report.items.map((i) => [i.issueKey, i.verdict]));
    kinds.forEach((k, i) => expect(verdicts[run.keys[i]], `${run.keys[i]} (${k})`).toBe({ fixed: 'pass', broken: 'fail', unsure: 'uncertain' }[k]));

    const s = bothSurfaces(run);
    expect(s.headline.counts).toMatchObject({ pass: 3, fail: 3, uncertain: 1 });
    expect(run.rate.breakdown).toMatchObject({ verified: 3, broken: 3, review: 1 });
    expect(s.auditEstimate).toEqual({ stillBroken: 3, visitsPerMissedFix: 1.6, visits: 5 });
    expect(s.gadgetEstimate).toEqual(s.auditEstimate);
    expect(s.auditLine.line).toBe('An estimated 5 repeat visits: 3 still broken × 1.6 extra visits per missed fix (Aberdeen benchmark).');
    expect(s.gadgetLine).toEqual(s.auditLine);
  }, scaled(120000));

  it('R2. every closed work item verified: no estimate on either surface', async () => {
    const run = await runAudit('RPZ', ['fixed', 'fixed'], SAFE_SEEDS.slice(39, 41));
    const s = bothSurfaces(run);
    expect(s.headline.counts).toMatchObject({ pass: 2, fail: 0 });
    expect(s.auditEstimate.visits).toBe(0);
    expect(s.gadgetEstimate.visits).toBe(0);
    expect(s.auditLine).toBeNull();
    expect(s.gadgetLine).toBeNull();
  }, scaled(120000));
});
