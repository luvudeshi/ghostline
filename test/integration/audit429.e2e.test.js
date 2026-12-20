/**
 * E2E (#79): an Anthropic rate limit during an audit burst. In audit mode the primary and fallback
 * model are the same, so a 429 on every call used to become an uncertain "visual check unavailable"
 * row plus a review-queue entry. Now the audit event asks Forge to redeliver it (InvocationError with
 * FUNCTION_RETRY_REQUEST) without writing a row or the issue property; after MAX_RATE_LIMIT_RETRIES the
 * item is recorded as skipped ("rate limited"), never uncertain. A redelivered event does not verify
 * its finished items again. Live verifications keep today's flow; only the reason text names the 429.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, state, photosFor, baselinedIssue, uploadAfter, withNoUser, CONSUMERS, SAFE_SEEDS, REPORTER, TECH, DAY } = h;
const { MAX_RATE_LIMIT_RETRIES, rateLimitOf, retryDelaySec } = await import('../../src/jobs/audit.js');
const { auditConcurrencyLimit, AUDIT_CONCURRENCY } = await import('../../src/jobs/enqueue.js');
const { RATE_LIMITED_REASON } = await import('../../src/pipeline/analyze.js');
const { VISUAL_CHECK_UNAVAILABLE } = await import('../../src/pipeline/verdict.js');
const { BUDGET_PAUSED_REASON } = await import('../../src/pipeline/budget.js');
const { spendKey } = await import('../../src/settings.js');

h.installLifecycle();

afterEach(() => {
  delete process.env.GHOSTLINE_AUDIT_CONCURRENCY;
});

const ALL_KINDS = (httpStatus) => ({ baseline: { httpStatus }, pair: { httpStatus }, compare: { httpStatus }, claim: { httpStatus } });
const liftLimit = (marker) => {
  world.claude.rules = world.claude.rules.filter((r) => r.marker !== marker);
};
const callsFor = (marker) => world.claude.calls.filter((c) => c.text.includes(marker)).length;

/** A closed work item with a before/after pair and no live verdict (what an audit picks up). */
async function closedIssue(projectKey, seedIdx, marker) {
  const p = await photosFor(SAFE_SEEDS[seedIdx]);
  const now = Date.now();
  const created = new Date(now - 20 * DAY).toISOString();
  const issue = world.jira.createIssue({
    projectKey,
    summary: `Cracked panel ${marker}`,
    reporter: REPORTER,
    assignee: TECH,
    status: 'done',
    created,
    resolutiondate: new Date(now - 10 * DAY).toISOString(),
    attachments: [
      { filename: `IMG_${6000 + seedIdx}.jpg`, bytes: p.before, created },
      { filename: `IMG_${6100 + seedIdx}.jpg`, bytes: p.afterFixed, author: TECH, created: new Date(now - 11 * DAY).toISOString() },
    ],
  });
  world.jira.events.length = 0; // historical data: no live triggers
  return issue;
}

/** Takes the audit events off the queue (the test delivers them itself, with a retry count). */
function takeAuditEvents() {
  const jobs = world.queue.filter((j) => j.queueKey === 'ghostline-audit');
  const rest = world.queue.filter((j) => j.queueKey !== 'ghostline-audit');
  world.queue.splice(0, world.queue.length, ...rest);
  return jobs;
}

/** Delivers an audit event the way Forge does, with `retryContext.retryCount`. */
const deliver = (job, retryCount) =>
  withNoUser(() => CONSUMERS['ghostline-audit']({ body: job.body, queueName: job.queueKey, jobId: job.jobId, retryContext: { retryCount, retryReason: 'FUNCTION_RETRY_REQUEST', retryData: null } }));

const report = (projectKey) => audit('getAuditReport', { projectKey });
const reviewQueue = async (projectKey) => {
  const q = await audit('listReviewQueue', { projectKey });
  return (Array.isArray(q) ? q : q?.items ?? []).map((i) => i.issueKey);
};

describe('audit under an Anthropic rate limit (#79)', () => {
  it('R1. a 429 on every call retries the audit event (no row, no review-queue entry); skipped, never uncertain, after 3 retries', async () => {
    const marker = 'mkrl429all';
    world.claude.when(marker, ALL_KINDS(429));
    const issue = await closedIssue('RLA', 40, marker);
    const started = await audit('startAudit', { projectKey: 'RLA', days: 180 });
    expect(started.error).toBeUndefined();
    const [job, ...others] = takeAuditEvents();
    expect(others).toEqual([]);
    expect(job.concurrency).toMatchObject({ limit: AUDIT_CONCURRENCY });

    for (let retryCount = 0; retryCount < MAX_RATE_LIMIT_RETRIES; retryCount++) {
      const res = await deliver(job, retryCount);
      expect(res).toEqual({ _retry: true, retryOptions: { retryAfter: expect.any(Number), retryReason: 'FUNCTION_RETRY_REQUEST' } });
      expect(res.retryOptions.retryAfter).toBeGreaterThanOrEqual(30);
      expect(res.retryOptions.retryAfter).toBeLessThanOrEqual(60);
      const r = await report('RLA');
      expect(r.items ?? []).toEqual([]);
      expect(r.run?.state).toBe('running');
      expect(state(issue.key)?.status).not.toBe('uncertain');
      expect(await reviewQueue('RLA')).toEqual([]);
    }
    // The audit model is also the fallback model: one model, 1 + MAX_RETRIES attempts per step.
    expect(new Set(world.claude.calls.map((c) => c.model))).toEqual(new Set(['claude-sonnet-5-5']));

    const last = await deliver(job, MAX_RATE_LIMIT_RETRIES);
    expect(last?._retry).toBeUndefined();
    const r = await report('RLA');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ issueKey: issue.key, verdict: 'skipped' });
    expect(r.items[0].reasons[0]).toBe('Skipped: rate limited');
    expect(r.run.state).toBe('done');
    expect(state(issue.key)?.status).not.toBe('uncertain');
    expect(await reviewQueue('RLA')).toEqual([]);
    await drain(); // anything else the run queued (recurrence sweep) settles
  }, scaled(90000));

  it('R2. a redelivered event with several work items does not verify its finished items again', async () => {
    const okMarker = 'mkrlfine';
    const limitedMarker = 'mkrllimited';
    world.claude.when(limitedMarker, ALL_KINDS(429));
    const fine = await closedIssue('RLB', 41, okMarker);
    const limited = await closedIssue('RLB', 42, limitedMarker);
    expect((await audit('startAudit', { projectKey: 'RLB', days: 180 })).error).toBeUndefined();
    const [first] = takeAuditEvents();
    const job = { ...first, body: { auditRunId: first.body.auditRunId, issueKeys: [fine.key, limited.key] } };

    const res = await deliver(job, 0);
    expect(res?._retry).toBe(true);
    let items = (await report('RLB')).items;
    expect(items.map((i) => i.issueKey)).toEqual([fine.key]);
    const fineCalls = callsFor(okMarker);
    expect(fineCalls).toBeGreaterThan(0);

    // The limit lifts before the redelivery: only the rate-limited item is verified now.
    liftLimit(limitedMarker);
    const again = await deliver(job, 1);
    expect(again?._retry).toBeUndefined();
    expect(callsFor(okMarker)).toBe(fineCalls);
    items = (await report('RLB')).items;
    expect(items.map((i) => i.issueKey).sort()).toEqual([fine.key, limited.key].sort());
    expect(items.every((i) => i.verdict !== 'skipped')).toBe(true);
    await drain();
  }, scaled(120000));

  it('R3. 529 overloaded retries too; other model failures keep today\'s uncertain row', async () => {
    const overloaded = 'mkrl529';
    world.claude.when(overloaded, ALL_KINDS(529));
    await closedIssue('RLC', 43, overloaded);
    expect((await audit('startAudit', { projectKey: 'RLC', days: 180 })).error).toBeUndefined();
    const [job] = takeAuditEvents();
    expect((await deliver(job, 0))?._retry).toBe(true);
    liftLimit(overloaded);

    const refused = 'mkrlrefuse';
    world.claude.when(refused, { pair: { refusal: true } });
    const issue = await closedIssue('RLD', 44, refused);
    expect((await audit('startAudit', { projectKey: 'RLD', days: 180 })).error).toBeUndefined();
    const [job2] = takeAuditEvents();
    const res = await deliver(job2, 0);
    expect(res?._retry).toBeUndefined();
    expect((await report('RLD')).items[0]).toMatchObject({ issueKey: issue.key, verdict: 'uncertain' });
    expect(state(issue.key).status).toBe('uncertain');
    // Drop the RLC run's pending work (it was retried above, not under test here).
    world.queue.length = 0;
  }, scaled(120000));

  it('R4. live verify: a 429 keeps the uncertain verdict and leads with the rate-limit reason', async () => {
    const seed = SAFE_SEEDS[40];
    const marker = 'mkrllive';
    const issue = await baselinedIssue('RLE', seed, { summary: `Cracked panel ${marker}` });
    world.claude.when(marker, { pair: { httpStatus: 429 } });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    const s = state(issue.key);
    expect(s.status).toBe('uncertain');
    expect(s.verdict.reasons[0]).toBe(RATE_LIMITED_REASON);
    expect(s.verdict.reasons).toContain(VISUAL_CHECK_UNAVAILABLE);
  }, scaled(90000));

  it('R5. GHOSTLINE_AUDIT_CONCURRENCY sets the per-run audit concurrency (default 4, clamped 1-8)', async () => {
    expect(auditConcurrencyLimit({})).toBe(4);
    expect(auditConcurrencyLimit({ GHOSTLINE_AUDIT_CONCURRENCY: '2' })).toBe(2);
    expect(auditConcurrencyLimit({ GHOSTLINE_AUDIT_CONCURRENCY: '0' })).toBe(1);
    expect(auditConcurrencyLimit({ GHOSTLINE_AUDIT_CONCURRENCY: '99' })).toBe(8);
    expect(auditConcurrencyLimit({ GHOSTLINE_AUDIT_CONCURRENCY: 'lots' })).toBe(4);
    expect(auditConcurrencyLimit({ GHOSTLINE_AUDIT_CONCURRENCY: ' ' })).toBe(4);

    process.env.GHOSTLINE_AUDIT_CONCURRENCY = '1';
    await closedIssue('RLF', 41, 'mkrlconc');
    expect((await audit('startAudit', { projectKey: 'RLF', days: 180 })).error).toBeUndefined();
    const [job] = takeAuditEvents();
    expect(job.concurrency).toMatchObject({ limit: 1 });
  });

  it('R7. a budget stop (#80) is not a rate limit: no redelivery, the uncertain row and review-queue entry with the budget reason', async () => {
    const issue = await closedIssue('RLG', 45, 'mkrlbudget');
    await world.kvs.set(spendKey(), { costUsd: 1e6 }); // far over any budget
    expect((await audit('startAudit', { projectKey: 'RLG', days: 180 })).error).toBeUndefined();
    const [job] = takeAuditEvents();
    const before = world.fetchLog.filter((u) => u.startsWith('https://api.anthropic.com/')).length;
    const res = await deliver(job, 0);
    expect(res?._retry).toBeUndefined();
    expect(world.fetchLog.filter((u) => u.startsWith('https://api.anthropic.com/')).length).toBe(before);
    const [item] = (await report('RLG')).items;
    expect(item).toMatchObject({ issueKey: issue.key, verdict: 'uncertain' });
    expect(item.reasons).toContain(BUDGET_PAUSED_REASON);
    expect(state(issue.key).status).toBe('uncertain');
    expect(await reviewQueue('RLG')).toEqual([issue.key]);
    world.queue.length = 0;
  }, scaled(90000));

  it('R8. the per-item audit log line (#78) says rate-limited-retry on a redelivery request and skipped after the last retry', async () => {
    const marker = 'mkrllog';
    world.claude.when(marker, ALL_KINDS(429));
    const issue = await closedIssue('RLH', 46, marker);
    expect((await audit('startAudit', { projectKey: 'RLH', days: 180 })).error).toBeUndefined();
    const [job] = takeAuditEvents();
    const info = vi.spyOn(console, 'info');
    const itemLines = () => info.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[ghostline] audit item ') && l.includes(`issue=${issue.key} `));
    try {
      expect((await deliver(job, 0))?._retry).toBe(true);
      expect(itemLines()).toEqual([expect.stringContaining('verdict=rate-limited-retry ms=')]);
      expect((await deliver(job, MAX_RATE_LIMIT_RETRIES))?._retry).toBeUndefined();
      expect(itemLines()).toHaveLength(2);
      expect(itemLines()[1]).toContain('verdict=skipped ms=');
    } finally {
      info.mockRestore();
    }
    world.queue.length = 0;
  }, scaled(90000));

  it('R6. pure helpers: rateLimitOf and retryDelaySec', () => {
    const v = (rateLimit, unanswered = { samePlace: 'model-unavailable' }) => ({ verdict: 'uncertain', analysis: { rateLimit, unanswered } });
    expect(rateLimitOf(v({ status: 429, retryAfterSec: 12 }))).toEqual({ status: 429, retryAfterSec: 12 });
    expect(rateLimitOf(v({ status: 529 }))).toEqual({ status: 529, retryAfterSec: null });
    expect(rateLimitOf(v({ status: 500 }))).toBeNull();
    expect(rateLimitOf(v(undefined))).toBeNull();
    expect(rateLimitOf(v({ status: 429 }, { samePlace: 'check-failed' }))).toBeNull();
    expect(rateLimitOf({ ...v({ status: 429 }), verdict: 'pass' })).toBeNull();
    expect(retryDelaySec(12)).toBe(12);
    expect(retryDelaySec(0.2)).toBe(1);
    expect(retryDelaySec(5000)).toBe(900);
    expect(retryDelaySec(null, () => 0)).toBe(30);
    expect(retryDelaySec(undefined, () => 0.9999)).toBe(60);
  });
});
