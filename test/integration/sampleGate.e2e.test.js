/**
 * E2E: the Done gate on the sample project (src/resolvers/sampleGate.js, issue #75), against FakeJira's
 * workflow model: the bulk workflow read, capabilities, project usages, update/validation and update,
 * with Jira running the app's validator only on transitions that carry its rule.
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
const { world, audit, admin, drain, state, ADMIN, TECH, REVIEWER } = h;
const { GATE_EXTENSION_KEY } = await import('./fakes/jira.js');
const plan = await import('../../static/audit/src/lib/samplePlan.js');
const { DEFAULT_SAMPLE_PROJECT } = await import('../../src/resolvers/sampleData.js');

h.installLifecycle();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../../static/audit/public');
const MANIFEST = plan.parseManifest(JSON.parse(readFileSync(path.join(PUBLIC, 'sample/manifest.json'), 'utf8')));
const photo = (p) => {
  const bytes = readFileSync(path.join(PUBLIC, p));
  return { base64: bytes.toString('base64'), mimeType: plan.mimeFor(p) };
};

async function call(name, payload, accountId = ADMIN) {
  const res = await audit(name, payload, accountId);
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

/** The installer's order: create the project, turn the gate on, then the sample work items. */
async function createProject(projectKey = 'GHST', accountId = ADMIN) {
  const r = await call('sampleCreateProject', { projectKey, name: projectKey === 'GHST' ? DEFAULT_SAMPLE_PROJECT.name : `${projectKey} demo` }, accountId);
  expect(r.pending).toBeFalsy();
  return r.project.key;
}

/** One case through every installer step (no wait: the fake clock is real). */
async function installCase(key, c, accountId = ADMIN) {
  const { issueKey } = await call('sampleCreateIssue', { projectKey: key, caseId: c.id, kind: c.kind, meta: c.meta }, accountId);
  for (const step of plan.planInstall([c], []).find((x) => x.case.id === c.id).steps.filter((s) => s !== 'create' && s !== 'wait')) {
    if (step === 'before' || step === 'after') {
      const p = step === 'before' ? c.before : c.after;
      await call('sampleAttach', { issueKey, filename: plan.sampleFilename(c.id, step, p), ...photo(p), asTechnician: step === 'after' }, accountId);
    } else if (step === 'comment' && c.meta.resolutionComment) {
      await call('sampleComment', { issueKey, text: c.meta.resolutionComment }, accountId);
    } else if (step === 'close') {
      const res = await call('sampleClose', { issueKey }, accountId);
      expect(res.warning, `${c.id} closes with a resolution`).toBeUndefined();
    }
  }
  return issueKey;
}

const ruleCount = (key) =>
  world.jira.projectWorkflow(key).transitions.reduce((n, t) => n + t.validators.filter((v) => v.parameters?.key === GATE_EXTENSION_KEY).length, 0);

describe('Done gate on the sample project', () => {
  it('G1. fresh site: the gate goes on with no manual editing, all 24 samples install, history still closes, a fake fix is blocked', async () => {
    world.jira.useWorkflows();
    const key = await createProject();
    expect(world.jira.gatedTransitions(key)).toEqual([]);
    const before = await call('sampleGateStatus', { projectKey: key });
    expect(before).toMatchObject({ projectKey: 'GHST', on: false, enforced: true });
    expect(before.manual).toBeUndefined();
    expect(before.workflows).toEqual([{ id: expect.any(String), name: 'Software Simplified Workflow for Project GHST', on: false, transitions: [{ id: '31', name: 'Done', gated: false }] }]);

    const on = await call('sampleEnableGate', { projectKey: key });
    expect(on).toMatchObject({ on: true, added: 1 });
    expect(world.jira.gatedTransitions(key)).toEqual(['Done']);
    const rule = world.jira.projectWorkflow(key).transitions.find((t) => t.id === '31').validators[0];
    // Built from the Forge context and the workflow capabilities: this app and this environment.
    expect(rule).toMatchObject({ ruleKey: 'forge:expression-validator', parameters: { key: GATE_EXTENSION_KEY, disabled: 'false', config: '', tag: '' } });
    expect(rule.parameters.id).toMatch(/^[0-9a-f-]{36}$/);
    // Everything else in the workflow went back exactly as read.
    const wf = world.jira.projectWorkflow(key);
    expect(wf.transitions.filter((t) => t.id !== '31').every((t) => t.validators.length === 0)).toBe(true);
    expect(wf.statuses.map((s) => s.statusReference)).toEqual(['10000', '3', '10001']);

    // The admin Setup checklist now shows the validator on a published workflow.
    const setup = await admin('getSetupStatus', {});
    expect(setup.items.validator).toMatchObject({ ok: true, workflows: [{ name: wf.name, draft: false, transitions: ['Done'], rules: 1 }] });

    // Idempotent: a second run adds nothing and writes nothing.
    const updates = world.jira.workflowUpdates.length;
    const version = wf.version.versionNumber;
    expect(await call('sampleEnableGate', { projectKey: key })).toMatchObject({ on: true, added: 0 });
    expect(world.jira.workflowUpdates).toHaveLength(updates);
    expect(world.jira.projectWorkflow(key).version.versionNumber).toBe(version);
    expect(ruleCount(key)).toBe(1);

    // All 24 samples install; the 16 history items close with a resolution through the gate (ghostline-exempt).
    const keys = {};
    for (const c of MANIFEST.cases) keys[c.id] = await installCase(key, c);
    const history = MANIFEST.cases.filter((c) => c.kind === 'history');
    expect(history).toHaveLength(16);
    expect(MANIFEST.cases).toHaveLength(24);
    for (const c of history) {
      const i = world.jira.issue(keys[c.id]);
      expect(i.fields.status.statusCategory.key, c.id).toBe('done');
      expect(i.fields.resolutiondate, c.id).toBeTruthy();
      expect(i.fields.labels).not.toContain('ghostline-exempt');
    }
    await drain();

    // "See the gate block a fake fix": an open sample, moved to Done as the user, is refused by Ghostline.
    const live = keys['live-02'];
    expect(state(live)?.status).toBe('baselined');
    const t0 = Date.now();
    const tried = await call('sampleTryDone', { issueKey: live });
    expect(Date.now() - t0).toBeLessThan(scaled(10000)); // 10 s on an idle machine and in CI
    expect(tried).toMatchObject({ attempted: true, blocked: true, status: 'To Do' });
    expect(tried.message).toMatch(/^Ghostline: Done is blocked because no after photo has been verified yet/);
    expect(world.jira.issue(live).fields.status.name).toBe('To Do');
    // It was tried as the user, so Jira ran the validator for them.
    const posts = world.jira.requests.filter((r) => r.method === 'POST' && r.path.includes(`/issue/${live}/transitions`));
    expect(posts.map((r) => r.accountId)).toEqual([ADMIN]);
    await drain();
  }, scaled(240000));

  it('G2. a workflow shared with another project is never modified; the guide gets the manual steps', async () => {
    world.jira.useWorkflows();
    world.jira.addProject('FAC', 'Facilities');
    const key = await createProject();
    world.jira.shareWorkflow('FAC', key);
    const res = await call('sampleEnableGate', { projectKey: key });
    expect(res.on).toBe(false);
    expect(res.manual.reason).toMatch(/also used by other projects/);
    expect(res.manual.steps).toHaveLength(4);
    expect(res.manual.path).toBe('/plugins/servlet/project-config/GHST/workflows');
    expect(world.jira.workflowUpdates).toEqual([]);
    expect(world.jira.gatedTransitions('FAC')).toEqual([]);
    expect(world.jira.requests.some((r) => r.path.startsWith('/rest/api/3/workflows/update'))).toBe(false);
  });

  it('G3. copies the exact rule an admin added by hand elsewhere (FAC), with a new rule id', async () => {
    world.jira.useWorkflows();
    world.jira.addProject('FAC', 'Facilities');
    world.jira.addGateRuleBy('FAC', '31', { config: '{"note":"manual"}', tag: 'from-editor' });
    const key = await createProject();
    const res = await call('sampleEnableGate', { projectKey: key });
    expect(res).toMatchObject({ on: true, added: 1 });
    const mine = world.jira.projectWorkflow(key).transitions.find((t) => t.id === '31').validators[0];
    const fac = world.jira.projectWorkflow('FAC').transitions.find((t) => t.id === '31').validators[0];
    expect(mine.parameters).toMatchObject({ key: GATE_EXTENSION_KEY, config: '{"note":"manual"}', tag: 'from-editor', disabled: 'false' });
    expect(mine.parameters.id).not.toBe(fac.parameters.id);
    // FAC was only read.
    expect(world.jira.workflowUpdates.flatMap((u) => u.payload.workflows.map((w) => w.id))).toEqual([world.jira.projectWorkflow(key).id]);
  });

  it('G4. permissions: browse-only users are refused, project admins without Jira admin get the manual steps', async () => {
    world.jira.useWorkflows();
    const key = await createProject();
    world.jira.deny(REVIEWER, 'BROWSE_PROJECTS', key);
    expect((await audit('sampleEnableGate', { projectKey: key }, REVIEWER)).error).toBe(`Project ${key} wasn't found, or you don't have access to it.`);
    // #361: the gate status refuses in the same words.
    expect((await audit('sampleGateStatus', { projectKey: key }, REVIEWER)).error).toBe(`Project ${key} wasn't found, or you don't have access to it.`);
    world.jira.deny(TECH, 'ADMINISTER_PROJECTS', key);
    expect((await call('sampleEnableGate', { projectKey: key }, TECH)).manual.reason).toMatch(/needs a Jira administrator/);
    const pa = 'u-project-admin';
    world.jira.addUser({ accountId: pa });
    world.jira.deny(pa, 'ADMINISTER');
    expect((await call('sampleEnableGate', { projectKey: key }, pa)).manual.reason).toMatch(/needs Jira administrator rights/);
    expect(world.jira.workflowUpdates).toEqual([]);
  });

  it('G5. the app refused by Jira: the admin user makes the change instead', async () => {
    world.jira.useWorkflows();
    world.jira.refuseWorkflowUpdateAsApp = 403;
    const key = await createProject();
    expect(await call('sampleEnableGate', { projectKey: key })).toMatchObject({ on: true, added: 1 });
    expect(world.jira.workflowUpdates.map((u) => u.principal)).toEqual(['user']);
  });

  it('G6. team-managed project: its own project-scoped workflow gets the gate', async () => {
    world.jira.useWorkflows();
    world.jira.availableTemplates = ['com.pyxis.greenhopper.jira:gh-simplified-agility-kanban'];
    const key = await createProject();
    expect(world.jira.projectWorkflow(key).scope.type).toBe('PROJECT');
    const res = await call('sampleEnableGate', { projectKey: key });
    expect(res).toMatchObject({ on: true, added: 1, path: '/jira/software/projects/GHST/settings/issuetypes' });
  });

  it('G7. "Move to Done" only runs while the gate is on, refuses verified work items, and undoes an unexpected pass', async () => {
    world.jira.useWorkflows();
    const key = await createProject();
    const c = MANIFEST.cases.find((x) => x.id === 'live-02');
    const issueKey = await installCase(key, c);
    await drain();

    // Gate off: nothing is attempted.
    const off = await call('sampleTryDone', { issueKey });
    expect(off).toMatchObject({ attempted: false, gate: false });
    expect(world.jira.requests.some((r) => r.method === 'POST' && r.path.includes('/transitions'))).toBe(false);

    await call('sampleEnableGate', { projectKey: key });
    // The validator lets it through after all (e.g. an exempt rule elsewhere): moved back at once.
    const validators = world.jira.validators.splice(0);
    const passed = await call('sampleTryDone', { issueKey });
    expect(passed).toMatchObject({ attempted: true, blocked: false, moved: true, reopened: true, status: 'To Do' });
    expect(world.jira.issue(issueKey).fields.status.name).toBe('To Do');
    world.jira.validators.push(...validators);

    // Only open sample work items.
    const hist = await installCase(key, MANIFEST.cases.find((x) => x.id === 'history-01'));
    expect((await audit('sampleTryDone', { issueKey: hist }, ADMIN)).error).toMatch(/closed sample/);
    const real = world.jira.createIssue({ projectKey: key, summary: 'Real work', reporter: ADMIN, labels: ['ghostline-sample', 'ghostline-sample-live-09'] });
    expect((await audit('sampleTryDone', { issueKey: real.key }, ADMIN)).error).toMatch(/not a Ghostline sample/);
    await drain();
  }, scaled(120000));

  it('G8. the admin page leaves the project out of enforcement: the gate is not reported on', async () => {
    world.jira.useWorkflows();
    const key = await createProject();
    await call('sampleEnableGate', { projectKey: key });
    const saved = await admin('saveSettings', { settings: { enforcement: { allProjects: false, projects: ['FAC'] } } });
    expect(saved.error).toBeUndefined();
    const s = await call('sampleGateStatus', { projectKey: key });
    expect(s).toMatchObject({ on: false, enforced: false });
    expect(s.manual.reason).toMatch(/leaves GHST out of enforcement/);
  });
});
