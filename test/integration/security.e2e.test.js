/**
 * E2E regression tests for the security review findings (real handlers, fake Forge + Jira + Claude).
 * Each `it` names the finding it pins down.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, state, photosFor, baselinedIssue, uploadAfter, gate, SAFE_SEEDS, TECH, REVIEWER, ADMIN } = h;

h.installLifecycle();

/** A work item whose AFTER photo (uploaded by TECH, the assignee) came back UNCERTAIN. */
async function uncertainIssue(projectKey, seedIdx = 7) {
  const seed = SAFE_SEEDS[seedIdx];
  const marker = `mksec${seedIdx}${projectKey.toLowerCase()}`;
  world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
  const issue = await baselinedIssue(projectKey, seed, { summary: `Cracked panel ${marker}` });
  await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
  await drain();
  expect(state(issue.key).status).toBe('uncertain');
  return issue;
}

const reviewRows = (issueKey) => world.sql.tables.get('review_decisions').rows.filter((r) => r.issue_key === issueKey);

describe('security: reviewer overrides', () => {
  it('F1/SEC-1: an editor without reviewer permission cannot approve; the assignee/uploader cannot approve their own fix', async () => {
    const issue = await uncertainIssue('SECA');
    // The technician can edit the work item but is not a project admin.
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS');
    let r = await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, TECH);
    expect(r.error).toMatch(/permission/i);
    expect(state(issue.key).status).toBe('uncertain');
    expect((await gate(issue.key)).result).toBe(false);

    // Even a project admin cannot approve their own work (assignee + AFTER photo author).
    world.jira.denied.get(TECH).delete('ADMINISTER_PROJECTS');
    r = await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, TECH);
    expect(r.error).toMatch(/your own fix/);
    expect(state(issue.key).status).toBe('uncertain');
    expect(reviewRows(issue.key)).toHaveLength(0);
  }, 60000);

  it('F2/SEC-4: one decision per work item; repeats cannot stack calibration rows; only a Jira admin can overturn', async () => {
    const issue = await uncertainIssue('SECB');
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, REVIEWER)).toEqual({ ok: true, status: 'override_pass' });
    for (let i = 0; i < 5; i++) {
      const again = await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, REVIEWER);
      expect(again.error).toMatch(/already decided/);
    }
    expect(reviewRows(issue.key)).toHaveLength(1);
    // A Jira admin may overturn it; the calibration row is replaced, not added.
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'reject', note: 'not fixed' }, ADMIN)).toEqual({ ok: true, status: 'override_fail' });
    const rows = reviewRows(issue.key);
    expect(rows).toHaveLength(1);
    expect(rows[0].decision).toBe('reject');
    await drain();
  }, 60000);
});

describe('security: the ghostline issue property is not trusted on its own', () => {
  it('F1(jira)/SEC-2: a user-written override_pass / pass property does not open the Done gate', async () => {
    const issue = await uncertainIssue('SECC');
    const afterId = state(issue.key).verdict.after.attachmentId;
    // What `PUT /rest/api/3/issue/{key}/properties/ghostline` by an editor would do:
    world.jira.issue(issue.key).properties.ghostline = { ...state(issue.key), status: 'override_pass' };
    let g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(/changed outside Ghostline/);
    world.jira.issue(issue.key).properties.ghostline = { status: 'pass', verdict: { after: { attachmentId: afterId } } };
    expect((await gate(issue.key)).result).toBe(false);
    const t = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).not.toBe('done');
    expect(t).toBeTruthy();
  }, 60000);
});
