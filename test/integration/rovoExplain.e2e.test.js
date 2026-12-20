/**
 * E2E: the Rovo / MCP action `explain-verdict` (src/rovo/actions.js + src/rovo/format.js) on
 * verdicts produced by the real pipeline: PASS, a hard-forensics FAIL (reused photo), UNCERTAIN
 * followed by a reviewer decision, and work items with nothing to explain yet. Skipped when the
 * action is not registered.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, rovo, audit, admin, drain, state, photosFor, baselinedIssue, uploadAfter, fileIssue, SAFE_SEEDS, REVIEWER } = h;
const { ACTION_KEYS } = await import('../../src/rovo/actions.js');
const { VISUAL_CHECK_UNAVAILABLE } = await import('../../src/pipeline/verdict.js');

h.installLifecycle();

const SITE = 'https://fake-site.atlassian.net';
const explain = (issueKey, accountId = REVIEWER) => rovo('explain-verdict', { issueKey }, accountId);

describe.skipIf(!ACTION_KEYS.includes('explain-verdict'))('Rovo explain-verdict e2e', () => {
  it('E1. PASS: forensics, the three questions with confidence, what was compared, decision rule, links', async () => {
    const seed = SAFE_SEEDS[3];
    const issue = await baselinedIssue('EXP', seed, { comments: [] });
    world.jira.addCommentAs(issue.key, h.TECH, 'Replaced the cracked panel and sealed the edges.');
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    const st = state(issue.key);
    expect(st.status).toBe('pass');

    const r = await explain(issue.key);
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ issueKey: issue.key, status: 'pass', verdict: 'pass', gateOpen: true, title: issue.fields.summary });
    expect(r.confidence).toBe(st.verdict.confidence);
    expect(r.narrative[0]).toMatch(/^1\. Photo checks first \(they need no visual check\): no check flagged anything\./);
    expect(r.narrative[1]).toMatch(/^2\. Claude located the .* in the before photo \(boxed\)/);
    expect(r.narrative[2]).toMatch(/^3\. Answers: same place: yes \((sure|fairly sure|unsure), \d+%\); fixed: yes \((sure|fairly sure|unsure), \d+%\); matches the comment: yes \((sure|fairly sure|unsure), \d+%\)\./);
    expect(r.narrative.at(-1)).toMatch(/^4\. Decision: .* Final: /);
    expect(r.questions.map((q) => [q.key, q.answer, q.asked])).toEqual([
      ['samePlace', 'yes', true],
      ['defectResolved', 'yes', true],
      ['claimSupported', 'yes', true],
    ]);
    expect(r.questions.every((q) => typeof q.question === 'string' && q.confidence > 0)).toBe(true);
    expect(r.forensics.find((f) => f.check.startsWith('Reused'))).toMatchObject({ result: 'passed' });
    expect(r.forensics.find((f) => f.check.startsWith('Alignment with the ghost'))).toMatchObject({ result: 'passed', detail: '82% aligned' });
    expect(r.compared.before.attachmentId).toBe(st.baseline.before.attachmentId);
    expect(r.compared.after.attachmentId).toBe(st.verdict.after.attachmentId);
    expect(r.compared.resolutionComment).toBe('Replaced the cracked panel and sealed the edges.');
    expect(r.compared.zoomedCrops).toBe(true);
    expect(r.decisionRule).toMatch(/pass threshold \(70%\)/);
    expect(r.reviewerChecklist[0]).toMatch(/evidence image/);
    expect(r.summary.split('\n').length).toBeLessThanOrEqual(5);
    expect(r.summary.startsWith('1. Photo checks first')).toBe(true);
    expect(r.links).toEqual({ [issue.key]: `${SITE}/browse/${issue.key}` });
    // Read-only: explaining never changes the work item or calls the model.
    const calls = world.claude.count;
    await explain(issue.key);
    expect(world.claude.count).toBe(calls);
    expect(state(issue.key)).toEqual(st);
  }, scaled(60000));

  it('E2. reused after photo: the failed photo check is explained, the visual check was not run, the other work item is linked', async () => {
    const [s1, s2] = [SAFE_SEEDS[5], SAFE_SEEDS[6]];
    const first = await baselinedIssue('EXP', s1);
    await uploadAfter(first.key, (await photosFor(s1)).afterFixed);
    await drain();
    expect(state(first.key).status).toBe('pass');
    const second = await baselinedIssue('EXP', s2);
    await uploadAfter(second.key, (await photosFor(s1)).afterFixed); // the first ticket's photo again
    await drain();
    expect(state(second.key).status).toBe('fail');

    const r = await explain(second.key);
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ status: 'fail', verdict: 'fail', gateOpen: false });
    expect(r.forensics.find((f) => f.check.startsWith('Reused'))).toMatchObject({ result: 'flagged' });
    expect(r.narrative[0]).toMatch(/1 check flagged/);
    expect(r.narrative[1]).toBe('2. Because a photo check failed, the visual check was skipped: these photos cannot prove this fix.');
    expect(r.questions.every((q) => q.asked === false)).toBe(true);
    expect(r.decisionRule).toBe('A photo check failed, so the result is Not fixed without running the visual check (rule 1).');
    expect(r.reviewerChecklist.some((c) => c.includes('Open the other work item'))).toBe(true);
    expect(r.links).toMatchObject({ [second.key]: `${SITE}/browse/${second.key}`, [first.key]: `${SITE}/browse/${first.key}` });
  }, scaled(60000));

  it('E3. UNCERTAIN, then a reviewer approval: the rule says why it went to review, then that the reviewer decided', async () => {
    const seed = SAFE_SEEDS[7];
    const marker = 'mke3unsure';
    world.claude.when(marker, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const issue = await baselinedIssue('EXP', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('uncertain');
    let r = await explain(issue.key);
    expect(r).toMatchObject({ status: 'uncertain', gateOpen: false });
    expect(r.decisionRule).toMatch(/went to a reviewer instead of guessing/);
    expect(r.decisionRule).toMatch(/certainty below the 70% pass threshold/);
    expect(r.narrative.at(-1)).toMatch(/Final: Needs review \(unsure, 55%\)\.$/);

    expect((await audit('submitReview', { issueKey: issue.key, decision: 'approve', note: 'Checked on site' })).ok).toBe(true);
    r = await explain(issue.key);
    expect(r).toMatchObject({ status: 'override_pass', gateOpen: true, verdict: 'uncertain' });
    expect(r.decisionRule).toBe("A reviewer approved the fix; a reviewer's decision outranks the visual check (it had said Needs review).");
    expect(r.narrative.at(-1)).toBe('Reviewer note: "Checked on site".');
  }, scaled(60000));

  it('E4. nothing to explain yet; admin PASS minimum is the threshold quoted; permission and input errors', async () => {
    const bare = world.jira.createIssue({ projectKey: 'EXP', summary: 'No photos', reporter: h.REPORTER, status: 'inprogress' });
    let r = await explain(bare.key);
    expect(r).toMatchObject({ status: 'none', verdict: null, narrative: ['Ghostline has not read any photos on this work item yet.'] });
    const base = await baselinedIssue('EXP', SAFE_SEEDS[8]);
    r = await explain(base.key);
    expect(r.narrative[0]).toMatch(/^The before photo was read \(reported problem: .+\), but no after photo has been verified yet\.$/);

    // The threshold the explanation quotes is the one the verdict used (admin PASS minimum).
    const cur = await admin('getSettings', {});
    expect((await admin('saveSettings', { settings: { thresholds: { passMinConfidence: 85 } }, expectedUpdatedAt: cur.settings.updatedAt })).ok).toBe(true);
    const seed = SAFE_SEEDS[9];
    const issue = await baselinedIssue('EXP', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    r = await explain(issue.key);
    expect(r.status).toBe('pass');
    expect(r.compared.passThreshold).toBe(85);
    expect(r.decisionRule).toMatch(/pass threshold \(85%\)/);

    world.jira.deny('u-outsider', 'BROWSE_PROJECTS', 'EXP');
    const denied = await explain(issue.key, 'u-outsider');
    expect(denied).toEqual({ error: `Work item ${issue.key} was not found or you do not have permission to see it.` });
    expect((await explain('not-a-key')).error).toMatch(/work item key/);
    expect((await explain('EXP-999')).error).toMatch(/not found/);
    // Issue key from the Rovo context when the user is looking at the work item.
    const ctx = await h.asUserContext(REVIEWER, () =>
      h.app.rovoActions({ context: { cloudId: 'fake-cloud', moduleKey: 'explain-verdict', jira: { issueKey: issue.key } } }, { moduleKey: 'explain-verdict' }),
    );
    expect(ctx).toMatchObject({ issueKey: issue.key, status: 'pass' });
    void fileIssue;
  }, scaled(60000));

  it('E5. visual check unavailable: the decision rule names it (new reason text from verdict.js)', async () => {
    const seed = SAFE_SEEDS[10];
    const marker = 'mke5refuse';
    world.claude.when(marker, { compare: { refusal: true } });
    const issue = await baselinedIssue('EXP', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    const st = state(issue.key);
    expect(st.status).toBe('uncertain');
    expect(st.verdict.reasons).toContain(VISUAL_CHECK_UNAVAILABLE);

    const r = await explain(issue.key);
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ status: 'uncertain', verdict: 'uncertain', gateOpen: false });
    expect(r.decisionRule).toBe('The visual check was unavailable, so only the photo checks ran and the result defaults to Needs review.');
    expect(r.narrative.at(-1)).toMatch(/^4\. Decision: The visual check was unavailable, so only the photo checks ran and the result defaults to Needs review\. Final: Needs review/);
    expect(r.reasons).toContain(VISUAL_CHECK_UNAVAILABLE);
  }, scaled(60000));
});
