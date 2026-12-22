/**
 * E2E (#80): the per-install AI spend guard and the per-run audit cap, through the real triggers, queue
 * consumers and resolvers on the fake Forge/Jira/Claude platform.
 *  - over the monthly budget: no request reaches api.anthropic.com, the photo checks still run and the
 *    verdict is Needs review with the budget reason; the job reads the spend total at most once;
 *  - the guard fails open: a malformed or unreadable total, or a budget of 0, never blocks a verdict;
 *  - every job adds its cost to the month's running total;
 *  - an audit over more eligible work items than maxAuditItems checks only the most recent ones and the
 *    report says how many it left out.
 */
import { describe, it, expect, vi } from 'vitest';
import { WhereConditions } from '@forge/kvs';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, admin, audit, drain, state, photosFor, baselinedIssue, uploadAfter, SAFE_SEEDS, REPORTER, TECH, DAY } = h;
const { SETTINGS_KEY, DEFAULT_SETTINGS, spendKey, _resetSettingsMemo } = await import('../../src/settings.js');
const { BUDGET_PAUSED_REASON } = await import('../../src/pipeline/budget.js');
const { VISUAL_CHECK_UNAVAILABLE } = await import('../../src/pipeline/verdict.js');

h.installLifecycle();

const anthropicCalls = () => world.fetchLog.filter((u) => u.startsWith('https://api.anthropic.com/')).length;

async function setThresholds(patch) {
  await world.kvs.set(SETTINGS_KEY, { ...DEFAULT_SETTINGS, thresholds: { ...DEFAULT_SETTINGS.thresholds, ...patch } });
  _resetSettingsMemo();
}

async function ledgerTotal() {
  const { results } = await world.kvs.query().where('key', WhereConditions.beginsWith('spendlog:')).limit(100).getMany();
  return results.reduce((a, r) => a + r.value.costUsd, 0);
}

/** Counts KVS reads of the month's spend total while `fn` runs. */
async function countSpendReads(fn) {
  const get = vi.spyOn(world.kvs, 'get');
  try {
    await fn();
    return get.mock.calls.filter(([k]) => String(k).startsWith('spend:')).length;
  } finally {
    get.mockRestore();
  }
}

describe('monthly AI budget', () => {
  it('over budget: no Claude request, photo checks still ran, Needs review with the budget reason, one spend read', async () => {
    const issue = await baselinedIssue('FAC', SAFE_SEEDS[0]);
    expect(anthropicCalls()).toBeGreaterThan(0); // the baseline ran under budget
    await world.kvs.set(spendKey(), { costUsd: 40.5 }); // default budget: $40
    const before = anthropicCalls();

    const reads = await countSpendReads(async () => {
      await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[0])).afterFixed, { alignmentScore: 0.2 });
      await drain();
    });

    expect(anthropicCalls()).toBe(before);
    expect(reads).toBe(1);
    const s = state(issue.key);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.verdict).toBe('uncertain');
    expect(s.verdict.reasons).toContain(BUDGET_PAUSED_REASON);
    expect(s.verdict.reasons[0]).toBe(VISUAL_CHECK_UNAVAILABLE);
    // Forensics ran: the low ghost-overlay match is a photo-check flag on the verdict.
    expect(s.verdict.flags.map((f) => f.code)).toContain('low_alignment');
    expect(s.verdict.analysis.unanswered.samePlace).toBe('model-unavailable');
  });

  it('a malformed spend total fails open: the visual check runs', async () => {
    const issue = await baselinedIssue('FAC', SAFE_SEEDS[1]);
    await world.kvs.set(spendKey(), 'not a number');
    const before = anthropicCalls();
    await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[1])).afterFixed);
    await drain();
    expect(anthropicCalls()).toBeGreaterThan(before);
    expect(state(issue.key).verdict.reasons).not.toContain(BUDGET_PAUSED_REASON);
    expect(state(issue.key).status).toBe('pass');
  });

  it('an unreadable spend total fails open: the visual check runs', async () => {
    const issue = await baselinedIssue('FAC', SAFE_SEEDS[2]);
    await world.kvs.set(spendKey(), { costUsd: 999 });
    const realGet = world.kvs.get.bind(world.kvs);
    const get = vi.spyOn(world.kvs, 'get').mockImplementation(async (k) => {
      if (String(k).startsWith('spend:')) throw new Error('KVS is down');
      return realGet(k);
    });
    try {
      const before = anthropicCalls();
      await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[2])).afterFixed);
      await drain();
      expect(anthropicCalls()).toBeGreaterThan(before);
      expect(state(issue.key).status).toBe('pass');
    } finally {
      get.mockRestore();
    }
  });

  it('a budget of 0 means no limit', async () => {
    await setThresholds({ monthlyBudgetUsd: 0 });
    await world.kvs.set(spendKey(), { costUsd: 5000 });
    const issue = await baselinedIssue('FAC', SAFE_SEEDS[0]);
    await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[0])).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
  });

  it('each job adds its cost to the month total, and the admin page reads it against the budget', async () => {
    const issue = await baselinedIssue('FAC', SAFE_SEEDS[1]);
    const afterBaseline = await ledgerTotal();
    expect(afterBaseline).toBeGreaterThan(0);
    await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[1])).afterFixed);
    await drain();
    const total = await ledgerTotal();
    expect(total).toBeGreaterThan(afterBaseline);

    const usage = await admin('getUsage', {});
    expect(usage.error).toBeUndefined();
    expect(usage.budget).toMatchObject({ budgetUsd: 40, spentUsd: Math.round(total * 100) / 100, warn: false, paused: false });
    await world.kvs.set(spendKey(), { costUsd: 33 });
    expect((await admin('getUsage', {})).budget).toMatchObject({ spentUsd: Math.round((33 + total) * 100) / 100, fraction: Math.round(((33 + total) / 40) * 1000) / 1000, warn: true, paused: false });
  });

  it('settings validate and persist the two new fields', async () => {
    const cur = await admin('getSettings', {});
    expect(cur.settings.thresholds).toMatchObject({ monthlyBudgetUsd: 40, maxAuditItems: 150 });
    expect(cur.limits).toMatchObject({ monthlyBudgetUsd: [0, 10000], maxAuditItems: [1, 1000] });
    const bad = await admin('saveSettings', { settings: { thresholds: { monthlyBudgetUsd: -1, maxAuditItems: 0 } }, expectedUpdatedAt: cur.settings.updatedAt });
    expect(bad.errors.join(' ')).toMatch(/monthlyBudgetUsd/);
    expect(bad.errors.join(' ')).toMatch(/maxAuditItems/);
    const ok = await admin('saveSettings', { settings: { thresholds: { monthlyBudgetUsd: 0, maxAuditItems: 25 } }, expectedUpdatedAt: cur.settings.updatedAt });
    expect(ok.error).toBeUndefined();
    expect((await admin('getSettings', {})).settings.thresholds).toMatchObject({ monthlyBudgetUsd: 0, maxAuditItems: 25 });
  });
});

describe('audit item cap', () => {
  it('audits only the most recent maxAuditItems work items and records how many it left out', async () => {
    await setThresholds({ maxAuditItems: 2 });
    const now = Date.now();
    const keys = [];
    for (let i = 0; i < 3; i++) {
      const p = await photosFor(SAFE_SEEDS[i]);
      const created = new Date(now - 30 * DAY + i * DAY).toISOString();
      const fixedAt = new Date(now - 20 * DAY + i * DAY).toISOString(); // item 0 has the oldest after photo
      const issue = world.jira.createIssue({
        projectKey: 'FAC',
        summary: `Cracked panel ${i + 1}`,
        reporter: REPORTER,
        assignee: TECH,
        status: 'done',
        created,
        resolutiondate: new Date(now - 10 * DAY + i * DAY).toISOString(),
        attachments: [
          { filename: `IMG_${6000 + i}.jpg`, bytes: p.before, created },
          { filename: `IMG_${7000 + i}.jpg`, bytes: p.afterFixed, author: TECH, created: fixedAt },
        ],
        comments: [{ author: TECH, text: 'Replaced the cracked panel.', created: fixedAt }],
      });
      keys.push(issue.key);
    }
    world.jira.events.length = 0; // historical data: no live triggers
    const started = await audit('startAudit', { projectKey: 'FAC', days: 90 });
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ eligible: 2, truncatedFrom: 3 });
    await drain();
    const report = await audit('getAuditReport', { projectKey: 'FAC' });
    expect(report.run).toMatchObject({ state: 'done', eligible: 2, truncatedFrom: 3 });
    expect(report.items.map((i) => i.issueKey).sort()).toEqual([keys[1], keys[2]].sort());
  });

  it('an audit under the cap has no truncatedFrom', async () => {
    const p = await photosFor(SAFE_SEEDS[0]);
    const now = Date.now();
    world.jira.createIssue({
      projectKey: 'FAC',
      summary: 'Cracked panel',
      reporter: REPORTER,
      assignee: TECH,
      status: 'done',
      created: new Date(now - 30 * DAY).toISOString(),
      resolutiondate: new Date(now - 10 * DAY).toISOString(),
      attachments: [
        { filename: 'IMG_6100.jpg', bytes: p.before, created: new Date(now - 30 * DAY).toISOString() },
        { filename: 'IMG_7100.jpg', bytes: p.afterFixed, author: TECH, created: new Date(now - 20 * DAY).toISOString() },
      ],
      comments: [],
    });
    world.jira.events.length = 0;
    await audit('startAudit', { projectKey: 'FAC', days: 90 });
    await drain();
    const report = await audit('getAuditReport', { projectKey: 'FAC' });
    expect(report.run.eligible).toBe(1);
    expect(report.run.truncatedFrom).toBeUndefined();
  });
});
