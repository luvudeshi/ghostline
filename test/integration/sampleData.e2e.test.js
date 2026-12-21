/**
 * E2E: the "Load sample data" installer (src/resolvers/sampleData.js on the audit resolver), driven
 * exactly like static/audit/src/components/SampleDataInstaller.jsx drives it: the real plan helpers
 * from static/audit/src/lib/samplePlan.js, the real manifest and photo bytes from
 * static/audit/public/sample/, then the real triggers, baseline jobs and a retroactive audit.
 */
import { describe, it, expect, vi } from 'vitest';
import { scaled } from '../support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('@forge/api', () => import('./fakes/forge.js').then((m) => m.forgeApiModule()));
vi.mock('@forge/kvs', () => import('./fakes/forge.js').then((m) => m.forgeKvsModule()));
vi.mock('@forge/sql', () => import('./fakes/forge.js').then((m) => m.forgeSqlModule()));
vi.mock('@forge/events', () => import('./fakes/forge.js').then((m) => m.forgeEventsModule()));
vi.mock('@forge/teamwork-graph', () => import('./fakes/forge.js').then((m) => m.forgeTeamworkGraphModule()));

const h = await import('./harness.js');
const { world, audit, drain, gate, state, labels, ADMIN, REVIEWER, TECH } = h;
const { APP_ACCOUNT_ID, FAKE_APP_ID, FAKE_ENVIRONMENT_ID, adfText } = await import('./fakes/jira.js');
const plan = await import('../../static/audit/src/lib/samplePlan.js');
const { NO_RESOLUTION_WARNING, DEFAULT_SAMPLE_PROJECT } = await import('../../src/resolvers/sampleData.js');
/** The issue property Jira keeps when the "Ghostline proof of fix" panel is on a work item. */
const PANEL_PROPERTY = `ari:cloud:ecosystem::extension/${FAKE_APP_ID}/${FAKE_ENVIRONMENT_ID}/static/ghostline-panel`;

h.installLifecycle();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../../static/audit/public');
const MANIFEST = plan.parseManifest(JSON.parse(readFileSync(path.join(PUBLIC, 'sample/manifest.json'), 'utf8')));

/** A few cases of every flavour: genuine fixes, a still-broken fix, a reused and an identical photo, a recurrence. */
const PICK = ['history-01', 'history-04', 'history-05', 'history-08', 'history-09', 'live-01', 'live-06'];
const CASES = MANIFEST.cases.filter((c) => PICK.includes(c.id));
const HISTORY = CASES.filter((c) => c.kind === 'history');
const LIVE = CASES.filter((c) => c.kind === 'live');

/** The browser's loadPhoto(): the bundled bytes, untouched (reused-photo cases rely on identical bytes). */
const photoCache = new Map();
function loadPhoto(p) {
  if (!photoCache.has(p)) {
    const bytes = readFileSync(path.join(PUBLIC, p));
    // The UI re-encodes anything above MAX_SEND_BYTES in a canvas; the shipped photos must not need it.
    expect(bytes.length, `${p} must fit one invoke payload untouched`).toBeLessThanOrEqual(plan.MAX_SEND_BYTES);
    photoCache.set(p, { base64: bytes.toString('base64'), mimeType: plan.mimeFor(p), bytes });
  }
  return photoCache.get(p);
}

/** The UI's call(): `{ error }` results become thrown errors. */
async function call(name, payload, accountId) {
  const res = await audit(name, payload, accountId);
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

const retry = (fn) => plan.withRetry(fn, { wait: async () => {} });
const tick = () => new Promise((r) => setTimeout(r, 3));

/**
 * Mirrors SampleDataInstaller install(): ensureProject -> sampleStatus -> planInstall -> history
 * rows then live rows through runPool(DEFAULT_CONCURRENCY) -> runCase step by step.
 */
async function runInstaller({ projectKey = DEFAULT_SAMPLE_PROJECT.key, name = DEFAULT_SAMPLE_PROJECT.name, cases = CASES, accountId = ADMIN, history = true, live = true } = {}) {
  let r = await call('sampleCreateProject', { projectKey, name }, accountId);
  for (let i = 0; r?.pending && i < 6; i++) r = await call('sampleCreateProject', { projectKey, name, resume: r.resume }, accountId);
  expect(r.pending).toBeFalsy();
  const key = r.project.key;
  const status = await retry(() => call('sampleStatus', { projectKey: key }, accountId));
  const p = plan.planInstall(cases, status.issues, { history, live });
  const rows = p.map((x) => ({ id: x.case.id, case: x.case, issueKey: x.issueKey, steps: x.steps, done: [], warning: null, error: null }));
  const runCase = async (row) => {
    const c = row.case;
    for (const step of row.steps) {
      if (step === 'create') {
        const res = await retry(() => call('sampleCreateIssue', { projectKey: key, caseId: c.id, kind: c.kind, meta: c.meta }, accountId));
        row.issueKey = res.issueKey;
      } else if (step === 'before' || step === 'after') {
        const pathOf = step === 'before' ? c.before : c.after;
        const photo = loadPhoto(pathOf);
        await retry(() =>
          call('sampleAttach', { issueKey: row.issueKey, filename: plan.sampleFilename(c.id, step, pathOf), base64: photo.base64, mimeType: photo.mimeType, asTechnician: step === 'after' }, accountId),
        );
      } else if (step === 'wait') {
        await tick(); // AFTER_WAIT_MS in the browser: the after photo must be strictly later
      } else if (step === 'comment') {
        if (c.meta.resolutionComment) await retry(() => call('sampleComment', { issueKey: row.issueKey, text: c.meta.resolutionComment }, accountId));
      } else if (step === 'close') {
        const res = await retry(() => call('sampleClose', { issueKey: row.issueKey }, accountId));
        row.warning = res?.warning || null;
      }
      row.done.push(step);
    }
  };
  const runSet = (set) =>
    plan.runPool(set.filter((x) => x.steps.length), plan.DEFAULT_CONCURRENCY, async (x) => {
      try {
        await runCase(x);
      } catch (e) {
        x.error = e.message;
      }
    });
  await runSet(rows.filter((x) => x.case.kind === 'history'));
  await runSet(rows.filter((x) => x.case.kind !== 'history'));
  return { key, created: r.created, project: r.project, rows, totals: plan.planTotals(p) };
}

const projectIssues = (key) => [...world.jira.issues.values()].filter((i) => i.fields.project.key === key);
const byCase = (key) => Object.fromEntries(projectIssues(key).map((i) => [i.fields.labels.find((l) => l.startsWith('ghostline-sample-')).slice('ghostline-sample-'.length), i]));
const snapshot = (key) =>
  projectIssues(key)
    .map((i) => ({ key: i.key, status: i.fields.status.name, labels: [...i.fields.labels].sort(), files: i.fields.attachment.map((a) => a.filename).sort(), comments: i.fields.comment.comments.length }))
    .sort((a, b) => a.key.localeCompare(b.key));

describe('Sample-data installer e2e (UI plan -> audit resolver -> Jira -> triggers -> audit)', () => {
  it('S1. fresh site: creates the demo project and every picked case; history closed with resolution, exempt removed; live baselined; re-run is a no-op', async () => {
    const out = await runInstaller();
    expect(out.rows.filter((r) => r.error)).toEqual([]);
    expect(out.created).toBe(true);
    expect(out.project).toMatchObject({ key: 'GHST', style: 'company-managed' });
    const project = world.jira.projects.get('GHST');
    expect(project).toMatchObject({ name: DEFAULT_SAMPLE_PROJECT.name, lead: ADMIN, templateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic' });
    expect(out.totals).toMatchObject({ cases: CASES.length, skipped: 0 });

    const issues = byCase('GHST');
    expect(Object.keys(issues).sort()).toEqual(CASES.map((c) => c.id).sort());
    for (const c of CASES) {
      const i = issues[c.id];
      expect(i.fields.summary).toBe(c.meta.summary);
      expect(i.fields.issuetype.name).toBe('Task'); // Task preferred over Epic/Subtask/Story/Bug
      expect(i.fields.reporter.accountId).toBe(ADMIN); // created as the user, not the app
      expect(i.fields.labels).toEqual(expect.arrayContaining(['ghostline-sample', `ghostline-sample-${c.id}`]));
      // The escape hatch only ever exists around the Done transition.
      expect(i.fields.labels).not.toContain('ghostline-exempt');
      const desc = adfText(i.fields.description);
      if (c.meta.location) expect(desc).toContain(c.meta.location);
      expect(desc).toContain(`case ${c.id}`);

      // The panel is on every sample work item from the first open: nobody has to find its button.
      expect(i.properties[PANEL_PROPERTY], `${c.id} has the panel`).toEqual([
        { added: expect.any(Number), id: expect.stringMatching(/^[0-9a-f]{8}$/), collapsed: false },
      ]);

      const before = i.fields.attachment.find((a) => a.filename === plan.sampleFilename(c.id, 'before', c.before));
      expect(before?.author.accountId, `${c.id} before photo by the user`).toBe(ADMIN);
      expect(world.jira.attachmentBytes(before.id).equals(loadPhoto(c.before).bytes)).toBe(true);
    }
    for (const c of HISTORY) {
      const i = issues[c.id];
      expect(i.fields.status.statusCategory.key, c.id).toBe('done');
      expect(i.fields.resolutiondate, `${c.id} needs a resolution date or the audit cannot see it`).toBeTruthy();
      expect(i.fields.resolution).toEqual({ id: '10000', name: 'Done' }); // picked from the transition screen
      const after = i.fields.attachment.find((a) => a.filename === plan.sampleFilename(c.id, 'after', c.after));
      expect(after?.author.accountId, `${c.id} after photo by the "technician" (app)`).toBe(APP_ACCOUNT_ID);
      expect(Date.parse(after.created)).toBeGreaterThan(Date.parse(i.fields.attachment[0].created));
      expect(world.jira.attachmentBytes(after.id).equals(loadPhoto(c.after).bytes)).toBe(true);
      const comments = i.fields.comment.comments;
      expect(comments).toHaveLength(1);
      expect(comments[0].author.accountId).toBe(ADMIN);
      expect(adfText(comments[0].body).trim()).toBe(c.meta.resolutionComment);
    }
    // The reused case really carries the other ticket's after photo bytes.
    const reused = issues['history-08'].fields.attachment.find((a) => a.filename.startsWith('after'));
    const original = issues['history-01'].fields.attachment.find((a) => a.filename.startsWith('after'));
    expect(world.jira.attachmentBytes(reused.id).equals(world.jira.attachmentBytes(original.id))).toBe(true);
    for (const c of LIVE) {
      const i = issues[c.id];
      expect(i.fields.status.statusCategory.key).not.toBe('done');
      expect(i.fields.attachment.map((a) => a.filename)).toEqual([plan.sampleFilename(c.id, 'before', c.before)]);
    }
    // Closing went through the real workflow validator with the exempt label on, as the app.
    const transitions = world.jira.requests.filter((r) => r.method === 'POST' && /\/transitions$/.test(r.path));
    expect(transitions).toHaveLength(HISTORY.length);
    expect(transitions.every((r) => r.principal === 'app')).toBe(true);

    // Triggers: the user's before photos get baselines; app-authored after photos are ignored.
    await drain();
    for (const c of LIVE) expect(state(issues[c.id].key)?.status, `${c.id} live baseline`).toBe('baselined');
    // Without the exempt label a live sample can't be closed without proof of fix.
    expect((await gate(issues['live-01'].key)).result).toBe(false);

    // Re-run: the plan is empty and nothing in Jira changes.
    const snap = snapshot('GHST');
    // Searches and the visibility check (bulkfetch) are reads sent as POST.
    const writes = () => world.jira.requests.filter((r) => r.method !== 'GET' && !/\/search\/|\/issue\/bulkfetch$/.test(r.path)).length;
    const requestsBefore = writes();
    const again = await runInstaller();
    expect(again.created).toBe(false);
    expect(again.totals).toMatchObject({ cases: CASES.length, steps: 0, skipped: CASES.length });
    expect(snapshot('GHST')).toEqual(snap);
    // Even replaying every step by hand is idempotent (a browser retry after a lost response).
    for (const c of CASES) {
      const k = issues[c.id].key;
      const created = await call('sampleCreateIssue', { projectKey: 'GHST', caseId: c.id, kind: c.kind, meta: c.meta }, ADMIN);
      expect(created).toMatchObject({ issueKey: k, created: false });
      const photo = loadPhoto(c.before);
      const att = await call('sampleAttach', { issueKey: k, filename: plan.sampleFilename(c.id, 'before', c.before), base64: photo.base64, mimeType: photo.mimeType }, ADMIN);
      expect(att.uploaded).toBe(false);
      if (c.kind === 'history') {
        expect((await call('sampleComment', { issueKey: k, text: c.meta.resolutionComment }, ADMIN)).added).toBe(false);
        expect(await call('sampleClose', { issueKey: k }, ADMIN)).toEqual({ ok: true, alreadyDone: true });
      }
    }
    expect(snapshot('GHST')).toEqual(snap);
    expect(writes()).toBe(requestsBefore); // no Jira write at all on a re-run
    await drain();

    // Audit the sample project: only the closed history tickets are eligible, every one gets a result.
    const started = await audit('startAudit', { projectKey: 'GHST', days: 30 }, REVIEWER);
    expect(started.error).toBeUndefined();
    expect(started.run).toMatchObject({ projectKey: 'GHST', eligible: HISTORY.length });
    await drain();
    const report = await audit('getAuditReport', { projectKey: 'GHST' }, REVIEWER);
    expect(report.error).toBeUndefined();
    expect(report.run).toMatchObject({ state: 'done', eligible: HISTORY.length, processed: HISTORY.length });
    const items = Object.fromEntries(report.items.map((i) => [i.issueKey, i]));
    expect(Object.keys(items).sort()).toEqual(HISTORY.map((c) => issues[c.id].key).sort());
    // Model verdicts: the fake Claude reads "crack = dark region", which the photographic sample
    // scenes (shadows, pipes, grout) do not follow, so only the forensic outcomes are pinned below.
    for (const c of HISTORY) expect(['pass', 'fail', 'uncertain'],`${c.id}: ${items[issues[c.id].key].reasons?.join(' | ')}`).toContain(items[issues[c.id].key].verdict);
    // Deterministic forensics on the real sample bytes: the reused after photo and the
    // before-photo-as-after are hard fails whatever the model says.
    const codes = (id) => items[issues[id].key].flags.map((f) => f.code);
    expect(items[issues['history-08'].key].verdict).toBe('fail');
    expect(codes('history-08')).toContain('after_reused_from_other_issue');
    expect(codes('history-01')).not.toContain('after_reused_from_other_issue');
    expect(items[issues['history-09'].key].verdict).toBe('fail');
    expect(report.summary.reusedClusters).toEqual([[issues['history-01'].key, issues['history-08'].key].sort()]);
    // The technician's resolution comment is stored with each item's evidence, so the audit page can quote
    // it next to the photos ("Crack repaired and painted." on a crack that is still there), even when a photo
    // check stopped the run before the visual check.
    for (const c of HISTORY) {
      const it = items[issues[c.id].key];
      expect(it.evidence?.claim, c.id).toBe(c.meta.resolutionComment);
      expect(it.claim, c.id).toBe(c.meta.resolutionComment);
    }
    const drill = await audit('getAuditItem', { projectKey: 'GHST', issueKey: issues['history-05'].key }, REVIEWER);
    expect(drill.item.claim).toBe('Crack repaired and painted.');
    // The audit is silent on the tickets themselves.
    for (const c of HISTORY) expect(world.jira.comments(issues[c.id].key)).toHaveLength(1);
  }, scaled(240000));

  it('S7. recurrence: a closed history ticket is indexed when the installer closes it, so the live repeat is linked at baseline', async () => {
    const cases = CASES.filter((c) => ['history-04', 'live-06'].includes(c.id));
    const out = await runInstaller({ cases });
    expect(out.rows.filter((r) => r.error)).toEqual([]);
    const issues = byCase('GHST');
    const hist = issues['history-04'].key;
    const live = issues['live-06'].key;
    // sampleClose hashed the closed ticket's photos (the app's own transition never reaches the trigger).
    const indexed = [...world.kvs.store.keys()].filter((k) => k.startsWith(`hash:GHST:${hist}:`));
    expect(indexed).toHaveLength(2);
    const after = (await Promise.all(indexed.map((k) => world.kvs.get(k)))).find((v) => v.role === 'after');
    expect(after.status).toBe('closed');

    await drain();
    const s = state(live);
    expect(s.status).toBe('baselined');
    expect(s.recurrenceOf.map((r) => r.issueKey)).toEqual([hist]);
    expect(world.jira.links).toEqual([expect.objectContaining({ inward: live, outward: hist, type: 'Relates' })]);
    expect(world.jira.commentTexts(live).filter((t) => t.startsWith('This problem came back.'))).toHaveLength(1);
    // The closed ticket itself is never touched.
    expect(world.jira.comments(hist)).toHaveLength(1);

    // The audit report's recurrence chains include the open repeat (recorded by the post-audit sweep).
    const started = await audit('startAudit', { projectKey: 'GHST', days: 30 }, REVIEWER);
    expect(started.error).toBeUndefined();
    await drain();
    const report = await audit('getAuditReport', { projectKey: 'GHST' }, REVIEWER);
    expect(report.summary.recurrences).toEqual(expect.arrayContaining([expect.objectContaining({ issueKey: live, of: hist })]));
    // Idempotent: no second link or comment.
    expect(world.jira.links).toHaveLength(1);
    expect(world.jira.commentTexts(live).filter((t) => t.startsWith('This problem came back.'))).toHaveLength(1);
  }, scaled(120000));

  it('S8. retroactive sweep: the live repeat was baselined before its history was indexed; the audit run links it afterwards', async () => {
    const cases = CASES.filter((c) => ['history-04', 'live-06'].includes(c.id));
    const out = await runInstaller({ cases });
    expect(out.rows.filter((r) => r.error)).toEqual([]);
    const issues = byCase('GHST');
    const hist = issues['history-04'].key;
    const live = issues['live-06'].key;
    // As if history-04 had been closed before Ghostline was installed: nothing about it in the index.
    for (const k of [...world.kvs.store.keys()].filter((k) => k.startsWith(`hash:GHST:${hist}:`))) world.kvs.store.delete(k);
    await drain();
    expect(state(live).status).toBe('baselined');
    expect(state(live).recurrenceOf).toEqual([]);
    expect(world.jira.links).toEqual([]);

    // The retroactive audit indexes the closed history, then sweeps the open work items.
    const started = await audit('startAudit', { projectKey: 'GHST', days: 30 }, REVIEWER);
    expect(started.error).toBeUndefined();
    const log = await drain();
    const sweep = log.find((l) => l.result?.recurrenceSweep)?.result.recurrenceSweep;
    expect(sweep).toMatchObject({ projectKey: 'GHST', checked: 1, linked: [expect.objectContaining({ issueKey: live, of: hist, method: 'hash' })] });

    expect(state(live).recurrenceOf.map((r) => r.issueKey)).toEqual([hist]);
    expect(state(live).status).toBe('baselined');
    expect(world.jira.links).toEqual([expect.objectContaining({ inward: live, outward: hist, type: 'Relates' })]);
    expect(world.jira.commentTexts(live).filter((t) => t.startsWith('This problem came back.'))).toHaveLength(1);
    expect(world.jira.comments(hist)).toHaveLength(1); // the audit stays silent on history
    const report = await audit('getAuditReport', { projectKey: 'GHST' }, REVIEWER);
    expect(report.summary.recurrences).toEqual([expect.objectContaining({ issueKey: live, of: hist })]);

    // A second audit run sweeps again without re-linking or re-announcing.
    await audit('startAudit', { projectKey: 'GHST', days: 31 }, REVIEWER);
    await drain();
    expect(world.jira.links).toHaveLength(1);
    expect(world.jira.commentTexts(live).filter((t) => t.startsWith('This problem came back.'))).toHaveLength(1);
    // find-recurrences (Rovo/MCP) sees the link too.
    const rec = await h.rovo('find-recurrences', { issueKey: live });
    expect(rec.recurrences.map((r) => r.issueKey)).toContain(hist);
  }, scaled(120000));

  it('S2. search index lag: a re-run right after creating never duplicates work items (KVS mapping)', async () => {
    world.jira.indexLag = true; // JQL cannot see anything the installer creates
    const cases = CASES.filter((c) => ['history-01', 'live-01'].includes(c.id));
    const first = await runInstaller({ cases });
    expect(first.rows.filter((r) => r.error)).toEqual([]);
    const snap = snapshot('GHST');
    expect(snap).toHaveLength(2);
    const second = await runInstaller({ cases });
    expect(second.totals.steps).toBe(0);
    expect(snapshot('GHST')).toEqual(snap);
    // With the KVS mapping gone too (e.g. data residency move), the index catching up still finds them.
    for (const k of [...world.kvs.store.keys()].filter((k) => k.startsWith('sample:'))) world.kvs.store.delete(k);
    world.jira.reindex();
    const third = await runInstaller({ cases });
    expect(third.totals.steps).toBe(0);
    expect(snapshot('GHST')).toEqual(snap);
    await drain();
  }, scaled(60000));

  it('S8. a work item someone labels as a sample by hand is never adopted (no app-authored uploads on it)', async () => {
    const c = CASES.find((x) => x.id === 'history-01');
    const r = await call('sampleCreateProject', { projectKey: 'GHST', name: DEFAULT_SAMPLE_PROJECT.name }, ADMIN);
    expect(r.project.key).toBe('GHST');
    // A real work item that a project member relabels with the sample case labels.
    const forged = world.jira.createIssue({ projectKey: 'GHST', summary: 'A real ticket', reporter: TECH, status: 'inprogress', labels: ['ghostline-sample', `ghostline-sample-${c.id}`] });
    // The status still lists it (the search sees the labels), but the installer never maps it.
    const status = await call('sampleStatus', { projectKey: 'GHST' }, ADMIN);
    expect(status.issues.map((i) => i.issueKey)).toContain(forged.key);
    const created = await call('sampleCreateIssue', { projectKey: 'GHST', caseId: c.id, kind: c.kind, meta: c.meta }, TECH);
    expect(created.created).toBe(true);
    expect(created.issueKey).not.toBe(forged.key);
    expect(await world.kvs.get(`sample:GHST:${c.id}`)).toMatchObject({ issueKey: created.issueKey });
    // So every sample step refuses the hand-labelled one: no app-authored after photo, no close.
    const photo = loadPhoto(c.after);
    for (const [fn, payload] of [
      ['sampleAttach', { issueKey: forged.key, filename: plan.sampleFilename(c.id, 'after', c.after), base64: photo.base64, mimeType: photo.mimeType, asTechnician: true }],
      ['sampleComment', { issueKey: forged.key, text: 'Fixed.' }],
      ['sampleClose', { issueKey: forged.key }],
    ]) {
      const res = await audit(fn, payload, TECH);
      expect(res.error, fn).toMatch(/not a Ghostline sample/);
    }
    expect(world.jira.issue(forged.key).fields.attachment).toHaveLength(0);
    expect(world.jira.issue(forged.key).fields.status.name).toBe('In Progress');
    await drain();
  }, scaled(60000));

  it('S3. no admin rights: creating a project is refused with guidance; an existing project works for a non-admin', async () => {
    const res = await audit('sampleCreateProject', { projectKey: 'NEWP', name: 'New sample project' }, TECH);
    expect(res.error).toMatch(/administrator/i);
    expect(res.error).toMatch(/Select an existing project/);
    expect(world.jira.projects.has('NEWP')).toBe(false);

    world.jira.addProject('FAC', 'Facilities');
    const cases = CASES.filter((c) => ['history-01', 'live-01'].includes(c.id));
    const out = await runInstaller({ projectKey: 'FAC', name: 'ignored', cases, accountId: TECH });
    expect(out.created).toBe(false);
    expect(out.rows.filter((r) => r.error)).toEqual([]);
    expect(snapshot('FAC').map((s) => s.status).sort()).toEqual(['Done', 'To Do']);
    await drain();
  }, scaled(60000));

  it('S4. template fallback: company-managed unavailable -> team-managed project; close warns that no resolution was set', async () => {
    world.jira.availableTemplates = ['com.pyxis.greenhopper.jira:gh-simplified-agility-kanban'];
    const cases = CASES.filter((c) => c.id === 'history-01');
    const out = await runInstaller({ cases });
    expect(out.project).toMatchObject({ key: 'GHST', style: 'team-managed' });
    expect(out.rows[0].error).toBeNull();
    const issue = byCase('GHST')['history-01'];
    expect(issue.fields.status.statusCategory.key).toBe('done');
    expect(issue.fields.resolutiondate).toBeNull();
    expect(out.rows[0].warning).toBe(NO_RESOLUTION_WARNING);
    expect(issue.fields.labels).not.toContain('ghostline-exempt');
    await drain();
  }, scaled(60000));

  it('S5. labels missing from the create screen: clear error, no orphan work item, nothing left pending', async () => {
    world.jira.addProject('NOLB', 'No labels', { labelsOnCreateScreen: false });
    const c = CASES.find((x) => x.id === 'live-01');
    const res = await audit('sampleCreateIssue', { projectKey: 'NOLB', caseId: c.id, kind: c.kind, meta: c.meta }, ADMIN);
    expect(res.error).toMatch(/Labels/);
    expect(projectIssues('NOLB')).toHaveLength(0);
    expect(await world.kvs.get('sample:NOLB:live-01')).toBeUndefined();
  });

  it('S6. permissions: no Create attachments -> refused; non-sample work items are never touched', async () => {
    const cases = CASES.filter((c) => c.id === 'live-01');
    const out = await runInstaller({ cases });
    const k = byCase('GHST')['live-01'].key;
    world.jira.deny(TECH, 'CREATE_ATTACHMENTS', 'GHST');
    const photo = loadPhoto(cases[0].after);
    const denied = await audit('sampleAttach', { issueKey: k, filename: 'after-live-01.jpg', base64: photo.base64, mimeType: 'image/jpeg' }, TECH);
    expect(denied.error).toMatch(/permission/i);
    expect(world.jira.issue(k).fields.attachment).toHaveLength(1);

    const other = world.jira.createIssue({ projectKey: 'GHST', summary: 'A real ticket', reporter: TECH, status: 'inprogress' });
    for (const [fn, payload] of [
      ['sampleClose', { issueKey: other.key }],
      ['sampleComment', { issueKey: other.key, text: 'hi' }],
      ['sampleAttach', { issueKey: other.key, filename: 'after-x.jpg', base64: photo.base64 }],
    ]) {
      const r = await audit(fn, payload, ADMIN);
      expect(r.error, fn).toMatch(/not a Ghostline sample/);
    }
    expect(world.jira.issue(other.key).fields.status.name).toBe('In Progress');
    expect(out.rows[0].error).toBeNull();
    await drain();
  }, scaled(60000));
});

describe('Rovo Fix Auditor conversation starters on a fresh judge site (GHST sample data only)', () => {
  it('S9. every starter routes to tools that answer with data: audit report, worst offender explained, review queue', async () => {
    const yaml = (await import('js-yaml')).default;
    const mf = yaml.load(readFileSync(path.resolve(HERE, '../../manifest.yml'), 'utf8'));
    const starters = mf.modules['rovo:agent'].find((a) => a.key === 'fix-auditor').conversationStarters;
    expect(starters).toHaveLength(4);
    // Nothing the installer does not create: no work item numbers (they depend on creation order), no other project.
    for (const s of starters) {
      expect(s, s).not.toMatch(/\b[A-Z][A-Z0-9_]+-\d+\b/);
      for (const word of s.match(/\b[A-Z]{2,10}\b/g) ?? []) expect(word, s).toBe(DEFAULT_SAMPLE_PROJECT.key);
    }

    // The installer's history cases (the same picks as S1); history-04 is steered to Needs review so the
    // review queue has an item, as on a real site where the audit queues its uncertain results.
    const cases = HISTORY;
    const steered = cases.find((c) => c.id === 'history-04').meta.summary;
    world.claude.when(steered, { compare: { defectResolved: 'yes', resolvedConfidence: 55 } });
    const out = await runInstaller({ cases, live: false });
    expect(out.rows.filter((r) => r.error)).toEqual([]);
    await drain();
    // The installer starts the audit itself (SampleDataInstaller.jsx), as a site admin.
    expect((await audit('startAudit', { projectKey: 'GHST', days: 30 }, ADMIN)).error).toBeUndefined();
    await drain();

    const ok = (r, tool) => {
      expect(r.error, `${tool}: ${r.error}`).toBeUndefined();
      expect(typeof r.summary, tool).toBe('string');
      expect(r.summary.trim().length, tool).toBeGreaterThan(0);
      expect(r.summary.split('\n').length, tool).toBeLessThanOrEqual(5);
      expect(Array.isArray(r.untrustedFields), tool).toBe(true);
      return r;
    };
    // 1. "Audit the Ghostline sample project (GHST): what share of Done work is really fixed?"
    // 2. "Which contractor has the worst real fix rate in GHST?"
    const report = ok(await h.rovo('get-audit-report', { projectKey: 'GHST' }, ADMIN), 'get-audit-report');
    expect(report.run).toMatchObject({ state: 'done', processed: cases.length });
    expect(report.headline).toMatch(/^\d+(\.\d)?% of \d+ audited Done work items still show the problem/);
    // Every sample work item names its contractor, so the ranking has rows (the full sample set has
    // enough items per contractor for a worst contractor; this subset is ranked as low-sample).
    expect(report.assigneeRanking.map((r) => r.name)).toEqual(expect.arrayContaining(['Northside HVAC Ltd', 'Apex Building Services']));
    // 3. "Which GHST work item has the strongest evidence the fix wasn't done, and why?"
    expect(report.worstOffenders.length).toBeGreaterThan(0);
    const worst = report.worstOffenders[0].issueKey;
    const why = ok(await h.rovo('explain-verdict', { issueKey: worst }, ADMIN), 'explain-verdict');
    expect(why).toMatchObject({ issueKey: worst, verdict: 'fail' });
    expect(why.narrative.length).toBeGreaterThan(1);
    // The audit is silent on the work item itself: the answer comes from the audit row, and says so.
    expect(why).toMatchObject({ source: 'audit', gateOpen: null });
    expect(why.summary.split('\n')[0]).toBe('Checked by the 30-day audit after it was closed as Done; there was no live check on this work item.');
    expect(why.questions.length).toBe(3);
    const evidence = ok(await h.rovo('get-fix-evidence', { issueKey: worst }, ADMIN), 'get-fix-evidence');
    expect(evidence).toMatchObject({ issueKey: worst, status: 'fail', verdict: 'fail', source: 'audit' });
    expect(evidence.summary).toMatch(/: Not fixed/);
    // 4. "What's waiting in the Ghostline review queue?"
    const queue = ok(await h.rovo('list-review-queue', {}, ADMIN), 'list-review-queue');
    const steeredKey = byCase('GHST')['history-04'].key;
    expect(queue.items.map((i) => i.issueKey)).toContain(steeredKey);
    expect(queue.untrustedFields).toContain('items[].summary');
    // The judge (who ran the installer) can decide a sample item: the after photo is the app's, nobody is assigned.
    const decided = ok(await h.rovo('decide-review', { issueKey: steeredKey, decision: 'approve', note: 'Checked on site' }, ADMIN), 'decide-review');
    expect(decided.status).toBe('override_pass');
  }, scaled(240000));
});
