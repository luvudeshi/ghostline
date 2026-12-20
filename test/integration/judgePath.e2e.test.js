/**
 * E2E: the judge's path on a fresh site (docs/JUDGES.md, the admin Get started page): load sample data
 * into GHST, verify a fix in the issue panel, then close it from the panel ("Close as verified").
 * GHST is created from the company-managed template, whose Done transition has a Resolution screen.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, panel, gate, drain, state, baselinedIssue, uploadAfter, photosFor, SAFE_SEEDS, ADMIN, REVIEWER } = h;
const { DEFAULT_SAMPLE_PROJECT } = await import('../../src/resolvers/sampleData.js');

h.installLifecycle();

async function call(name, payload, accountId = ADMIN) {
  const res = await audit(name, payload, accountId);
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

describe('Judge path on the sample project', () => {
  it('J1. a fix verified in the panel closes from the panel with a resolution, so the audit and the gadget count it', async () => {
    const created = await call('sampleCreateProject', { projectKey: DEFAULT_SAMPLE_PROJECT.key, name: DEFAULT_SAMPLE_PROJECT.name });
    expect(created).toMatchObject({ created: true, project: { key: 'GHST', style: 'company-managed' } });

    const seed = SAFE_SEEDS[1];
    const issue = await baselinedIssue('GHST', seed);
    const p = await photosFor(seed);
    expect((await uploadAfter(issue.key, p.afterFixed)).error).toBeUndefined();
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect(await gate(issue.key)).toEqual({ result: true });

    const closed = await panel('closeAsVerified', {}, issue.key);
    expect(closed).toEqual({ ok: true });
    const after = world.jira.issue(issue.key).fields;
    expect(after.status.statusCategory.key).toBe('done');
    expect(after.resolutiondate, 'the audit and the fix-rate gadget only count resolved work items').toBeTruthy();
    expect(after.resolution).toMatchObject({ name: 'Done' });
    await drain();

    // The audit (resolved >= -30d) finds the verified work item.
    const started = await audit('startAudit', { projectKey: 'GHST', days: 30 }, REVIEWER);
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ eligible: 1 });
    await drain();
  }, scaled(120000));
});
