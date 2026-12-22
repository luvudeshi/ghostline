/**
 * E2E regression tests for the security review findings (real handlers, fake Forge + Jira + Claude).
 * Each `it` names the finding it pins down.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md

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
  }, scaled(60000));

  it('F2/SEC-4: one decision per work item; repeats cannot stack calibration rows; only a Jira admin can overturn', async () => {
    const issue = await uncertainIssue('SECB');
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, REVIEWER)).toEqual({ ok: true, status: 'override_pass' });
    for (let i = 0; i < 5; i++) {
      const again = await audit('submitReview', { issueKey: issue.key, decision: 'approve' }, REVIEWER);
      expect(again.error).toMatch(/already decided/);
    }
    expect(reviewRows(issue.key)).toHaveLength(1);
    // A Jira admin may overturn it; the calibration row is replaced, not added.
    expect(await audit('submitReview', { issueKey: issue.key, decision: 'reject', note: 'not fixed' }, ADMIN)).toMatchObject({ ok: true, status: 'override_fail' });
    const rows = reviewRows(issue.key);
    expect(rows).toHaveLength(1);
    expect(rows[0].decision).toBe('reject');
    await drain();
  }, scaled(60000));
});

describe('security: the ghostline issue property is not trusted on its own', () => {
  it('F1(jira)/SEC-2: a user-written override_pass / pass property does not open the Done gate', async () => {
    const issue = await uncertainIssue('SECC');
    const afterId = state(issue.key).verdict.after.attachmentId;
    // What `PUT /rest/api/3/issue/{key}/properties/ghostline` by an editor would do:
    world.jira.issue(issue.key).properties.ghostline = { ...state(issue.key), status: 'override_pass' };
    let g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(/couldn't confirm this work item's verification record/);
    world.jira.issue(issue.key).properties.ghostline = { status: 'pass', verdict: { after: { attachmentId: afterId } } };
    expect((await gate(issue.key)).result).toBe(false);
    const t = await world.jira.transitionAs(TECH, issue.key, 'done');
    expect(world.jira.issue(issue.key).fields.status.statusCategory.key).not.toBe('done');
    expect(t).toBeTruthy();
  }, scaled(60000));
});

describe('security: issue-level visibility (issue security levels)', () => {
  async function restrictedAudit() {
    const pub = world.jira.createIssue({ projectKey: 'SECV', summary: 'Lobby light', reporter: h.REPORTER, assignee: TECH, status: 'done' });
    const secret = world.jira.createIssue({ projectKey: 'SECV', summary: 'Exec suite CCTV fault', reporter: h.REPORTER, assignee: REVIEWER, status: 'done' });
    world.jira.restrictIssue(secret.key, [REVIEWER, ADMIN]);
    const store = await import('../../src/store/sql.js');
    const run = await store.createAuditRun({ projectKey: 'SECV', days: 180 });
    await store.updateAuditRun(run.id, { state: 'done' });
    const reused = { code: 'after_reused_from_other_issue', hard: true, detail: `Same photo as ${secret.key}` };
    await store.addAuditItem({ runId: run.id, issueKey: pub.key, summary: 'Lobby light', assignee: 'Tom Technician', verdict: 'fail', confidence: 90, flags: [reused], reasons: [`The after photo is already attached to ${secret.key}.`], recurrenceOf: [secret.key] });
    await store.addAuditItem({ runId: run.id, issueKey: secret.key, summary: 'Exec suite CCTV fault', assignee: 'Secret Sam', verdict: 'fail', confidence: 95, flags: [], reasons: ['camera still dead'] });
    // The technician's quoted comment is free text: a restricted key in it must not reach a caller outside the level.
    await store.setAuditItemEvidence(run.id, pub.key, { v: 1, answers: {}, confidences: {}, claim: `Same fitting as ${secret.key}, swapped it.`, before: {}, after: {}, reasons: [`The after photo is already attached to ${secret.key}.`], flags: [reused] });
    return { pub, secret, run };
  }

  it('F4/SEC-5: audit report, item drill-down and Rovo get-audit-report hide restricted work items', async () => {
    const { pub, secret } = await restrictedAudit();
    const report = await audit('getAuditReport', { projectKey: 'SECV' }, TECH);
    expect(report.error).toBeUndefined();
    expect(report.items.map((i) => i.issueKey)).toEqual([pub.key]);
    expect(JSON.stringify(report)).not.toContain(secret.key);
    expect(JSON.stringify(report)).not.toContain('Secret Sam');
    expect(JSON.stringify(report)).not.toContain('CCTV');
    expect(await audit('getAuditItem', { projectKey: 'SECV', issueKey: secret.key }, TECH)).toMatchObject({ item: null });
    expect(report.items[0].claim).toBe('Same fitting as another work item, swapped it.');
    expect(report.items[0].evidence.claim).toBe('Same fitting as another work item, swapped it.');
    // The reasons quote the reused-photo source too (the row's top reason, the item detail, the Confluence "Why" column).
    expect(report.items[0].reasons).toEqual(['The after photo is already attached to another work item.']);
    expect(report.items[0].evidence.reasons).toEqual(['The after photo is already attached to another work item.']);
    expect(report.items[0].evidence.flags[0].detail).toBe('Same photo as another work item');
    expect(report.summary.worst.map((w) => w.reason)).toEqual(['The after photo is already attached to another work item.']);
    const drill = await audit('getAuditItem', { projectKey: 'SECV', issueKey: pub.key }, TECH);
    expect(drill.item.claim).toBe('Same fitting as another work item, swapped it.');
    expect(JSON.stringify(drill)).not.toContain(secret.key);
    const rovoReport = await h.rovo('get-audit-report', { projectKey: 'SECV' }, TECH);
    expect(JSON.stringify(rovoReport)).not.toContain(secret.key);
    // Someone inside the security level still sees everything.
    const full = await audit('getAuditReport', { projectKey: 'SECV' }, REVIEWER);
    expect(full.items.map((i) => i.issueKey).sort()).toEqual([pub.key, secret.key].sort());
    expect(full.items.find((i) => i.issueKey === pub.key).claim).toBe(`Same fitting as ${secret.key}, swapped it.`);
    expect(full.items.find((i) => i.issueKey === pub.key).reasons).toEqual([`The after photo is already attached to ${secret.key}.`]);
    expect((await audit('getAuditItem', { projectKey: 'SECV', issueKey: secret.key }, REVIEWER)).item.issueKey).toBe(secret.key);
    await drain();
  }, scaled(60000));

  it('F4/SEC-5: the review queue and Rovo issue results hide restricted work items', async () => {
    const pub = world.jira.createIssue({ projectKey: 'SECQ', summary: 'Door closer', reporter: h.REPORTER, status: 'inprogress' });
    const secret = world.jira.createIssue({ projectKey: 'SECQ', summary: 'Vault lock', reporter: h.REPORTER, status: 'inprogress' });
    world.jira.restrictIssue(secret.key, [REVIEWER, ADMIN]);
    const unsure = { status: 'uncertain', verdict: { verdict: 'uncertain', confidence: 60, reasons: ['glare'], flags: [] } };
    // Written through the app's own writer, so each record is sealed: the queue lists only records Ghostline wrote.
    const { setState } = await import('../../src/pipeline/jira.js');
    await setState(secret.key, unsure);
    await setState(pub.key, {
      ...unsure,
      recurrenceOf: [{ issueKey: secret.key }],
      verdict: { ...unsure.verdict, flags: [{ code: 'after_similar_to_other_issue', hard: false, detail: `Looks like the photo on ${secret.key}` }] },
    });
    world.jira.reindex?.();
    const q = await audit('listReviewQueue', { projectKey: 'SECQ' }, TECH);
    expect(q.map((r) => r.issueKey)).toEqual([pub.key]);
    expect(JSON.stringify(q)).not.toContain(secret.key);
    const all = await audit('listReviewQueue', { projectKey: 'SECQ' }, REVIEWER);
    expect(all.map((r) => r.issueKey).sort()).toEqual([pub.key, secret.key].sort());
    const ev = await h.rovo('get-fix-evidence', { issueKey: pub.key }, TECH);
    expect(ev.error).toBeUndefined();
    expect(JSON.stringify(ev)).not.toContain(secret.key);
    await drain();
  }, scaled(60000));

  it('#450: an equipment tag shaped like a work item key stays as written; a hidden work item is still not named', async () => {
    // The live sample case live-03 is titled like this, and every sample case carries such a tag.
    const pub = world.jira.createIssue({ projectKey: 'SECT', summary: 'Leak on condensate pipe above AHU-2', reporter: h.REPORTER, status: 'inprogress' });
    const secret = world.jira.createIssue({ projectKey: 'SECT', summary: 'Vault lock', reporter: h.REPORTER, status: 'inprogress' });
    world.jira.restrictIssue(secret.key, [REVIEWER, ADMIN]);
    const { setState } = await import('../../src/pipeline/jira.js');
    await setState(pub.key, {
      status: 'uncertain',
      verdict: {
        verdict: 'uncertain',
        confidence: 60,
        // The sample set's own tags: CHW-PR-112, WAL-1-004, AHU-2-CND (and AHU-2 in the title above).
        reasons: [
          'Same chilled water pipe, valve and asset tag CHW-PR-112.',
          'The wall panel tagged WAL-1-004 is behind the pipe in both photos.',
          `The after photo closely resembles a photo on ${secret.key}.`,
        ],
        flags: [{ code: 'after_similar_to_other_issue', hard: false, detail: `Looks like the photo on ${secret.key}`, sources: [secret.key] }],
        resolutionComment: 'Replaced the joint tagged AHU-2-CND above AHU-2.',
      },
    });
    world.jira.reindex?.();
    const [row] = await audit('listReviewQueue', { projectKey: 'SECT' }, TECH);
    expect(row).toMatchObject({
      issueKey: pub.key,
      summary: 'Leak on condensate pipe above AHU-2',
      reasons: [
        'Same chilled water pipe, valve and asset tag CHW-PR-112.',
        'The wall panel tagged WAL-1-004 is behind the pipe in both photos.',
        'The after photo closely resembles a photo on another work item.',
      ],
      flags: [{ detail: 'Looks like the photo on another work item', sources: [] }],
      resolutionComment: 'Replaced the joint tagged AHU-2-CND above AHU-2.',
    });
    expect(JSON.stringify(row)).not.toContain(secret.key);
    // Rovo (the Fix Auditor's answers): the tags reach the answer, the hidden work item does not.
    for (const action of ['get-fix-evidence', 'explain-verdict']) {
      const res = await h.rovo(action, { issueKey: pub.key }, TECH);
      expect(res.error, action).toBeUndefined();
      const text = JSON.stringify(res);
      for (const tag of ['CHW-PR-112', 'WAL-1-004', 'AHU-2-CND', 'above AHU-2']) expect(text, `${action}: ${tag}`).toContain(tag);
      expect(text, action).not.toContain('another work item-');
      expect(text, action).not.toContain(secret.key);
    }
    // Someone inside the security level reads the same tags, and the real key.
    const [full] = (await audit('listReviewQueue', { projectKey: 'SECT' }, REVIEWER)).filter((r) => r.issueKey === pub.key);
    expect(full.reasons[2]).toBe(`The after photo closely resembles a photo on ${secret.key}.`);
    expect(full.summary).toBe('Leak on condensate pipe above AHU-2');
    await drain();
  }, scaled(60000));
});

describe('security: who can (re-)run verification', () => {
  it('F6/F7: a browse-only viewer cannot queue verification or baselines (panel or Rovo)', async () => {
    const issue = await uncertainIssue('SECP', 9);
    world.jira.deny(h.REPORTER, 'EDIT_ISSUES');
    const calls = world.claude.count;
    expect((await h.panel('requestVerify', {}, issue.key, h.REPORTER)).error).toMatch(/permission/i);
    expect((await h.panel('requestBaseline', {}, issue.key, h.REPORTER)).error).toMatch(/permission/i);
    expect((await h.rovo('verify-fix', { issueKey: issue.key, force: true }, h.REPORTER)).error).toMatch(/permission/i);
    expect(state(issue.key).status).toBe('uncertain');
    expect(world.queue).toEqual([]);
    expect(world.claude.count).toBe(calls);
  }, scaled(60000));

  it('F6/F7: the technician cannot re-roll a judged photo or verify an older photo; a reviewer can re-run', async () => {
    const issue = await uncertainIssue('SECR', 10);
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS');
    const firstAfter = state(issue.key).verdict.after.attachmentId;
    const calls = world.claude.count;
    expect((await h.panel('requestVerify', {}, issue.key, TECH)).error).toMatch(/already checked/);
    const r = await h.rovo('verify-fix', { issueKey: issue.key, force: true }, TECH);
    expect(r).toMatchObject({ status: 'uncertain', pending: false });
    expect(r.message).toMatch(/already checked/);
    expect(world.claude.count).toBe(calls);
    expect(state(issue.key).status).toBe('uncertain');

    // A new capture is verified normally; picking the older photo again is refused.
    await uploadAfter(issue.key, (await photosFor(SAFE_SEEDS[10])).afterFixed);
    await drain();
    expect(String(state(issue.key).verdict.after.attachmentId)).not.toBe(String(firstAfter));
    expect((await h.panel('requestVerify', { afterAttachmentId: String(firstAfter) }, issue.key, TECH)).error).toMatch(/newest after photo/);

    // A reviewer (project admin) may re-run the check.
    expect(await h.panel('requestVerify', {}, issue.key, REVIEWER)).toEqual({ queued: true });
    await drain();
  }, scaled(60000));
});

describe('security: a reopened work item needs new proof', () => {
  it('F3(gate): reopening a verified work item resets the gate; the old photo cannot pass it again', async () => {
    const seed = SAFE_SEEDS[11];
    const issue = await baselinedIssue('SECO', seed);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('pass');
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(204);
    await drain();
    // The problem came back: the manager reopens it.
    expect((await world.jira.transitionAs(h.REPORTER, issue.key, 'inprogress')).status).toBe(204);
    await drain();
    const s = state(issue.key);
    expect(s.status).toBe('baselined');
    expect(s.reopenedAt).toEqual(expect.any(String));
    // Straight back to Done with no new work: blocked.
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(400);
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS');
    expect((await h.panel('requestVerify', {}, issue.key, TECH)).error).toMatch(/reopened/);
    expect(world.queue).toEqual([]);
  }, scaled(60000));
});

describe('security: starting audits', () => {
  it('F5/F6(audit): only a project admin can start an audit; windows snap to the UI presets', async () => {
    world.jira.createIssue({ projectKey: 'SECU', summary: 'Old ticket', reporter: h.REPORTER, status: 'done' });
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS');
    expect((await audit('startAudit', { projectKey: 'SECU', days: 3000 }, TECH)).error).toMatch(/Administer Projects/);
    expect((await h.rovo('run-fix-audit', { projectKey: 'SECU', days: 3001 }, TECH)).error).toMatch(/Administer Projects/);
    const r = await audit('startAudit', { projectKey: 'SECU', days: 3000 }, REVIEWER);
    expect(r.error).toBeUndefined();
    expect(r.run.days).toBe(365);
    expect((await audit('startAudit', { projectKey: 'SECU', days: 7 }, REVIEWER)).run.days).toBe(30);
    await drain();
  }, scaled(60000));
});

describe('security: the exempt label escape hatch', () => {
  it('SEC-3: the assignee cannot exempt their own failed fix; a reviewer-added label still works', async () => {
    const seed = SAFE_SEEDS[12];
    const marker = 'mksecexempt';
    world.claude.when(marker, { compare: { defectResolved: 'no', resolvedConfidence: 92 } });
    const issue = await baselinedIssue('SECX', seed, { summary: `Cracked panel ${marker}` });
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('fail');
    // The technician (assignee, author of the after photo) adds the label and tries to close.
    world.jira.setLabelsAs(TECH, issue.key, [...world.jira.issue(issue.key).fields.labels, 'ghostline-exempt']);
    await drain();
    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(/added by the person whose fix is being checked/);
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(400);
    // A reviewer removes and re-adds it: the documented escape hatch works.
    const others = world.jira.issue(issue.key).fields.labels.filter((l) => l !== 'ghostline-exempt');
    world.jira.setLabelsAs(REVIEWER, issue.key, others);
    world.jira.setLabelsAs(REVIEWER, issue.key, [...others, 'ghostline-exempt']);
    await drain();
    expect((await gate(issue.key)).result).toBe(true);
    // #490: a person who is neither a project admin nor a Jira admin cannot add it either.
    world.jira.deny(REVIEWER, 'ADMINISTER_PROJECTS');
    world.jira.deny(REVIEWER, 'ADMINISTER');
    const g2 = await gate(issue.key);
    expect(g2.result).toBe(false);
    expect(g2.errorMessage).toMatch(/only works when a project admin or Jira admin adds it/);
  }, scaled(60000));

  it('SEC-3b: whoever captured the after photo in the panel cannot exempt it either, though they were never the assignee (#338)', async () => {
    const seed = SAFE_SEEDS[13];
    const marker = 'mksecexemptcap';
    world.claude.when(marker, { compare: { defectResolved: 'no', resolvedConfidence: 92 } });
    const issue = await baselinedIssue('SECY', seed, { summary: `Cracked panel ${marker}` });
    // Someone else is, and always was, the assignee. The technician captures the after photo in the
    // panel, which uploads it as the app: Jira's attachment author is not the technician.
    world.jira.issue(issue.key).fields.assignee = world.jira.userRef(h.REPORTER);
    await uploadAfter(issue.key, (await photosFor(seed)).afterFixed);
    await drain();
    expect(state(issue.key).status).toBe('fail');
    const after = world.jira.issue(issue.key).fields.attachment.find((a) => a.filename.startsWith('ghostline-after-'));
    expect(after.author.accountId).not.toBe(TECH);
    world.jira.setLabelsAs(TECH, issue.key, [...world.jira.issue(issue.key).fields.labels, 'ghostline-exempt']);
    await drain();
    const g = await gate(issue.key);
    expect(g.result).toBe(false);
    expect(g.errorMessage).toMatch(/added by the person whose fix is being checked/);
    expect((await world.jira.transitionAs(TECH, issue.key, 'done')).status).toBe(400);
    // A reviewer removes and re-adds it: the escape hatch still works.
    const others = world.jira.issue(issue.key).fields.labels.filter((l) => l !== 'ghostline-exempt');
    world.jira.setLabelsAs(REVIEWER, issue.key, others);
    world.jira.setLabelsAs(REVIEWER, issue.key, [...others, 'ghostline-exempt']);
    await drain();
    expect((await gate(issue.key)).result).toBe(true);
  }, scaled(60000));
});
