// Done gate on the sample project (src/resolvers/sampleGate.js): pure helpers, plus the handler paths
// that are awkward to reach through FakeJira (stale versions, Jira validation errors, unreadable usages).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const m = vi.hoisted(() => ({
  app: vi.fn(),
  user: vi.fn(),
  perm: vi.fn(async () => true),
  kv: new Map(),
  ctx: vi.fn(() => ({ appAri: { appId: 'app-1' }, environmentAri: { environmentId: 'env-1' } })),
  settings: { enforcement: { allProjects: true, projects: [] } },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.user }), asApp: () => ({ requestJira: m.app }) };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp, getAppContext: m.ctx };
});
vi.mock('@forge/kvs', () => {
  const kvs = { get: async (k) => m.kv.get(k), set: async (k, v) => void m.kv.set(k, v), delete: async (k) => void m.kv.delete(k) };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (prefix) => ({ prefix }) } };
});
vi.mock('../src/settings.js', async (importOriginal) => ({ ...(await importOriginal()), getSettings: async () => m.settings }));
vi.mock('../src/resolvers/panel.js', async (importOriginal) => ({ ...(await importOriginal()), userHasPermissions: m.perm }));

const g = await import('../src/resolvers/sampleGate.js');

const KEY = 'ari:cloud:ecosystem::extension/app-1/env-1/static/ghostline-done-gate';
const STATUSES = [
  { id: '10000', name: 'To Do', statusCategory: 'TODO', statusReference: 's-todo' },
  { id: '3', name: 'In Progress', statusCategory: 'IN_PROGRESS', statusReference: 's-prog' },
  { id: '10001', name: 'Done', statusCategory: 'DONE', statusReference: 's-done' },
  { id: '10002', name: 'Closed', statusCategory: 'DONE', statusReference: 's-closed' },
];
const rule = (key = KEY, extra = {}) => ({ ruleKey: 'forge:expression-validator', parameters: { key, id: 'r1', config: '', disabled: 'false', tag: '', ...extra } });
const tr = (id, to, type = 'DIRECTED', validators = []) => ({ id, name: `T${id}`, type, toStatusReference: to, links: [], actions: [], triggers: [], properties: {}, validators });
const workflow = (over = {}) => ({
  id: 'wf-1',
  name: 'GHST workflow',
  version: { id: 'v1', versionNumber: 3 },
  scope: { type: 'GLOBAL' },
  statuses: STATUSES.map((s) => ({ statusReference: s.statusReference, layout: { x: 0, y: 0 }, properties: {}, deprecated: false })),
  transitions: [tr('1', 's-todo', 'INITIAL'), tr('11', 's-prog', 'GLOBAL'), tr('31', 's-done'), tr('41', 's-closed', 'GLOBAL', [{ ruleKey: 'system:check-permission-validator', parameters: { permissionKey: 'ADMINISTER_PROJECTS' } }])],
  ...over,
});

const res = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('pure helpers', () => {
  it('builds the extension key from the Forge context, and tolerates no context', () => {
    expect(g.appIdentity(m.ctx)).toEqual({ appId: 'app-1', environmentId: 'env-1' });
    expect(g.extensionKey({ appId: 'app-1', environmentId: 'env-1' })).toBe(KEY);
    expect(g.appIdentity(() => { throw new Error('no runtime'); })).toBeNull();
    expect(g.appIdentity(() => ({}))).toBeNull();
  });

  it('recognises the gate rule of this app in any environment, not other apps or modules', () => {
    const ident = { appId: 'app-1', environmentId: 'env-1' };
    expect(g.isGateRule(rule(), ident)).toBe(true);
    expect(g.isGateRule(rule(KEY.replace('env-1', 'env-prod')), ident)).toBe(true);
    expect(g.isGateRule(rule(KEY.replace('app-1', 'app-2')), ident)).toBe(false);
    expect(g.isGateRule(rule(KEY.replace('ghostline-done-gate', 'other')), ident)).toBe(false);
    expect(g.isGateRule({ ruleKey: 'system:check-permission-validator', parameters: {} }, ident)).toBe(false);
    expect(g.isGateRule(rule(), null)).toBe(true);
  });

  it('finds every non-create transition into a Done-category status', () => {
    const refs = g.doneStatusRefs(STATUSES);
    expect([...refs]).toEqual(['s-done', 's-closed']);
    const wf = workflow({ transitions: [...workflow().transitions, tr('2', 's-done', 'INITIAL')] });
    expect(g.transitionsIntoDone(wf, refs).map((t) => t.id)).toEqual(['31', '41']);
  });

  it('reports a workflow as gated only when every transition into Done has an active rule', () => {
    const refs = g.doneStatusRefs(STATUSES);
    expect(g.workflowGate(workflow(), refs)).toMatchObject({ on: false, transitions: [{ id: '31', gated: false }, { id: '41', gated: false }] });
    const half = workflow({ transitions: [tr('31', 's-done', 'DIRECTED', [rule()]), tr('41', 's-closed', 'GLOBAL', [rule(KEY, { disabled: 'true' })])] });
    expect(g.workflowGate(half, refs)).toMatchObject({ on: false, transitions: [{ gated: true }, { gated: false }] });
    expect(g.workflowGate(workflow({ transitions: [tr('11', 's-prog')] }), refs).on).toBe(false); // no Done transition at all
  });

  it('adds the rule once per transition into Done, keeps other rules, switches a disabled one back on', () => {
    const refs = g.doneStatusRefs(STATUSES);
    let n = 0;
    const make = () => g.gateRule(KEY, null, () => `id-${++n}`);
    const first = g.withGate(workflow(), refs, make);
    expect(first.added).toBe(2);
    const t41 = first.transitions.find((t) => t.id === '41');
    expect(t41.validators.map((v) => v.ruleKey)).toEqual(['system:check-permission-validator', 'forge:expression-validator']);
    expect(first.transitions.find((t) => t.id === '11').validators).toEqual([]);
    // Re-running on the result adds nothing.
    expect(g.withGate({ ...workflow(), transitions: first.transitions }, refs, make).added).toBe(0);
    // A switched-off rule is switched on, not duplicated.
    const off = workflow({ transitions: [tr('31', 's-done', 'DIRECTED', [rule(KEY, { disabled: 'true' })])] });
    const fixed = g.withGate(off, refs, make);
    expect(fixed.added).toBe(1);
    expect(fixed.transitions[0].validators).toEqual([rule(KEY, { disabled: 'false' })]);
  });

  it('copies a reference rule with a fresh id', () => {
    const copy = g.gateRule(KEY, rule(KEY, { config: '{"a":1}', tag: 't', id: 'old' }), () => 'new');
    expect(copy).toEqual({ ruleKey: 'forge:expression-validator', parameters: { key: KEY, config: '{"a":1}', tag: 't', id: 'new', disabled: 'false' } });
    expect(g.gateRule(KEY, null, () => 'x').parameters).toEqual({ key: KEY, config: '', tag: '', id: 'x', disabled: 'false' });
  });

  it('restates the workflow for /workflows/update: same version, statuses with name and category, conditions with an operation', () => {
    const wf = workflow({ transitions: [{ ...tr('31', 's-done'), conditions: { conditions: [] }, transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '3' } } }] });
    const body = g.updatePayload({ statuses: STATUSES }, [{ workflow: wf, transitions: wf.transitions }]);
    expect(body.workflows[0]).toMatchObject({ id: 'wf-1', version: { id: 'v1', versionNumber: 3 } });
    expect(body.workflows[0].statuses[0]).toEqual({ statusReference: 's-todo', properties: {}, layout: { x: 0, y: 0 } });
    expect(body.workflows[0].transitions[0].conditions).toEqual({ operation: 'ALL', conditions: [] });
    expect(body.workflows[0].transitions[0].transitionScreen).toEqual({ ruleKey: 'system:transition-screen', parameters: { screenId: '3' } });
    expect(body.statuses.map((s) => s.statusReference)).toEqual(['s-todo', 's-prog', 's-done', 's-closed']);
    expect(body.statuses[2]).toEqual({ id: '10001', name: 'Done', statusCategory: 'DONE', statusReference: 's-done', description: '' });
  });

  it('links to the right workflow settings and lists four steps', () => {
    expect(g.workflowPath('GHST', 'classic')).toBe('/plugins/servlet/project-config/GHST/workflows');
    expect(g.workflowPath('GHST', 'next-gen')).toBe('/jira/software/projects/GHST/settings/issuetypes');
    expect(g.manualSteps('GHST')).toHaveLength(4);
    // Step 1 starts with the words the guide turns into the link, for either project style.
    expect(g.manualSteps('GHST')[0].startsWith(g.manualLinkText('GHST'))).toBe(true);
    expect(g.manualSteps('GHST', 'next-gen')[0].startsWith(g.manualLinkText('GHST', 'next-gen'))).toBe(true);
    expect(g.manualLinkText('GHST', 'next-gen')).toBe('Open the work types of GHST');
  });

  it("#386 the steps name Jira's rule path as the judge guide does, and the mock preview shows the same steps", () => {
    const steps = g.manualSteps('GHST');
    expect(steps[2]).toBe('Under Rules, in Validate details, select Add validate details rule, choose Ghostline proof-of-fix, select Select, then select Add.');
    expect(steps[3]).toBe('Select Update workflow so the change is published.');
    // The guide's path was checked by hand on a real site (docs/JUDGES.md, section 3, step 5).
    const guide = readFileSync(new URL('../docs/JUDGES.md', import.meta.url), 'utf8');
    expect(guide).toContain('Under **Rules → Validate details**, select **Add validate details rule**, choose **Ghostline proof-of-fix**, select **Select**, then select **Add**.');
    expect(guide).toContain('Select **Update workflow**');
    for (const text of [guide, ...steps]) expect(text).not.toMatch(/Add rule\b/);
    // The mock preview (dev:mock, UI smoke) carries its own copy of the steps.
    const mock = readFileSync(new URL('../static/audit/src/dev/mockBridge.js', import.meta.url), 'utf8');
    for (const step of steps.slice(1)) expect(mock).toContain(`'${step}'`);
    // The settings page's setup checklist names the same controls.
    const admin = readFileSync(new URL('../static/admin/src/components/sections.jsx', import.meta.url), 'utf8');
    for (const name of ['Rules', 'Validate details', 'Add validate details rule', 'Ghostline proof-of-fix', 'Select', 'Add', 'Update workflow']) {
      expect(admin).toContain(`<strong>${name}</strong>`);
    }
    expect(admin).not.toMatch(/Add rule\b/);
  });
});

/** A scripted Jira for the handler: routes -> responses (functions get the parsed body). */
function jira(routes) {
  const calls = [];
  const handler = async (r, init = {}) => {
    const path = r.value;
    const method = init.method || 'GET';
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null });
    for (const [pattern, reply] of routes) {
      if (pattern.test(`${method} ${path}`)) return typeof reply === 'function' ? reply(init.body ? JSON.parse(init.body) : null, calls) : reply;
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { handler, calls };
}

const projectReply = () => res(200, { id: '100', key: 'GHST', style: 'classic', issueTypes: [{ id: '10001' }, { id: '10004' }] });
const readReply = (wf = workflow()) => () => res(200, { workflows: [wf, wf], statuses: STATUSES });
const req = (payload) => ({ payload: { projectKey: 'GHST', ...payload }, context: { accountId: 'u-admin' } });

describe('sampleEnableGate', () => {
  beforeEach(() => {
    m.kv.clear();
    m.perm.mockReset().mockResolvedValue(true);
    m.app.mockReset();
    m.user.mockReset().mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) return res(200, { permissions: { ADMINISTER: { havePermission: true } } });
      throw new Error(`unexpected user call ${r.value}`);
    });
    m.settings = { enforcement: { allProjects: true, projects: [] } };
  });

  it('#464: a Jira admin without Administer Projects on the project gets past the admin check; anyone else does not', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, readReply()],
      [/^GET \/rest\/api\/3\/workflow\/wf-1\/projectUsages/, res(200, { workflowId: 'wf-1', projects: { values: [{ id: '100' }, { id: '200' }] } })],
    ]);
    m.app.mockImplementation(j.handler);
    m.perm.mockImplementation(async (_scope, perms) => !perms.includes('ADMINISTER_PROJECTS'));
    // Jira admin (the beforeEach mypermissions answer): past the check, stopped later for an unrelated reason.
    let out = await g.handleSampleEnableGate(req());
    expect(out.manual.reason).not.toMatch(/needs a Jira administrator/);
    expect(out.manual.reason).toMatch(/also used by other projects/);
    // Not a Jira admin either: the manual steps, as before.
    m.kv.clear();
    m.app.mockImplementation(jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, readReply()],
    ]).handler);
    m.user.mockReset().mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) return res(200, { permissions: { ADMINISTER: { havePermission: false } } });
      throw new Error(`unexpected user call ${r.value}`);
    });
    out = await g.handleSampleEnableGate(req());
    expect(out.manual.reason).toMatch(/needs a Jira administrator/);
  });

  it('never modifies a workflow used by two projects', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, readReply()],
      [/^GET \/rest\/api\/3\/workflow\/wf-1\/projectUsages/, res(200, { workflowId: 'wf-1', projects: { values: [{ id: '100' }, { id: '200' }] } })],
    ]);
    m.app.mockImplementation(j.handler);
    const out = await g.handleSampleEnableGate(req());
    expect(out.on).toBe(false);
    expect(out.manual.reason).toMatch(/GHST workflow is also used by other projects/);
    expect(j.calls.some((c) => c.path.includes('/workflows/update'))).toBe(false);
  });

  it('treats unreadable usages as shared (fail safe)', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, readReply()],
      [/projectUsages/, res(500, { errorMessages: ['boom'] })],
    ]);
    m.app.mockImplementation(j.handler);
    expect((await g.handleSampleEnableGate(req())).manual.reason).toMatch(/also used by other projects/);
  });

  it('re-reads once after a version conflict, then writes against the new version', async () => {
    let version = 3;
    let gated = false;
    const current = () => {
      const wf = workflow({ version: { id: `v${version}`, versionNumber: version } });
      if (gated) for (const t of wf.transitions) if (['31', '41'].includes(t.id)) t.validators = [...t.validators, rule()];
      return wf;
    };
    let updates = 0;
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, () => projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, (b) => (b.workflowNames ? res(200, { workflows: [], statuses: [] }) : res(200, { workflows: [current()], statuses: STATUSES }))],
      [/projectUsages/, () => res(200, { projects: { values: [{ id: '100' }] } })],
      [/rule\/config/, () => res(200, { values: [], isLast: true })],
      [/workflows\/capabilities/, () => res(200, { forgeRules: [{ id: KEY, ruleKey: 'forge:expression-validator', ruleType: 'Validator' }] })],
      [/workflows\/update\/validation/, () => res(200, { errors: [] })],
      [
        /workflows\/update$/,
        (b) => {
          updates += 1;
          if (updates === 1) {
            version = 4; // someone published a change meanwhile
            return res(409, { errorMessages: ['The workflow has been updated by another user.'] });
          }
          expect(b.workflows[0].version).toEqual({ id: 'v4', versionNumber: 4 });
          gated = true;
          return res(200, { workflows: [], taskId: null });
        },
      ],
    ]);
    m.app.mockImplementation(j.handler);
    m.kv.set('gate:GHST', { any: false });
    const out = await g.handleSampleEnableGate(req());
    expect(out).toMatchObject({ on: true, added: 2 });
    expect(updates).toBe(2);
    expect(m.kv.has('gate:GHST')).toBe(false); // the panel's cached "off" is dropped
  });

  it("shows Jira's validation errors instead of writing", async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, (b) => (b.workflowNames ? res(200, { workflows: [] }) : res(200, { workflows: [workflow()], statuses: STATUSES }))],
      [/projectUsages/, res(200, { projects: { values: [{ id: '100' }] } })],
      [/rule\/config/, res(200, { values: [], isLast: true })],
      [/workflows\/capabilities/, res(200, { forgeRules: [] })],
      [/workflows\/update\/validation/, res(200, { errors: [{ level: 'ERROR', message: 'The rule is not available.' }, { level: 'WARNING', message: 'ignored' }] })],
    ]);
    m.app.mockImplementation(j.handler);
    const out = await g.handleSampleEnableGate(req());
    expect(out.manual.reason).toBe("Jira didn't accept the change: The rule is not available.");
    expect(j.calls.some((c) => /workflows\/update$/.test(c.path))).toBe(false);
    // Without capabilities or a reference rule, the key came from the Forge context.
    const sent = j.calls.find((c) => c.path.endsWith('/validation')).body.payload.workflows[0].transitions.find((t) => t.id === '31').validators[0];
    expect(sent.parameters.key).toBe(KEY);
  });

  it("Check again drops the panel's cached gate answer when it reads the workflow, and keeps it when it cannot", async () => {
    const wf = workflow({ transitions: [tr('31', 's-done', 'DIRECTED', [rule()]), tr('41', 's-closed', 'GLOBAL', [rule()])] });
    m.app.mockImplementation(
      jira([
        [/^GET \/rest\/api\/3\/project\/GHST$/, () => projectReply()],
        [/^POST \/rest\/api\/3\/workflows$/, () => res(200, { workflows: [wf], statuses: STATUSES })],
      ]).handler,
    );
    m.kv.set('gate:GHST', { any: false });
    expect((await g.handleSampleGateStatus(req())).on).toBe(true);
    expect(m.kv.has('gate:GHST')).toBe(false);

    m.app.mockImplementation(jira([[/project\/GHST$/, res(403, { errorMessages: ['No access'] })]]).handler);
    m.user.mockImplementation(async () => res(403, { errorMessages: ['No access'] }));
    m.kv.set('gate:GHST', { any: false });
    expect((await g.handleSampleGateStatus(req())).on).toBeNull();
    expect(m.kv.has('gate:GHST')).toBe(true);
  });

  it('reports a read failure as manual, never as off', async () => {
    m.app.mockImplementation(jira([[/project\/GHST$/, res(403, { errorMessages: ['No access'] })]]).handler);
    m.user.mockImplementation(async () => res(403, { errorMessages: ['No access'] }));
    const out = await g.handleSampleGateStatus(req());
    expect(out.on).toBeNull();
    expect(out.manual.reason).toMatch(/couldn't read the workflow of GHST/);
  });

  it("uses the rule key the workflow's capabilities offer when no rule exists on the site yet", async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, (b) => (b.workflowNames ? res(200, { workflows: [] }) : res(200, { workflows: [workflow()], statuses: STATUSES }))],
      [/projectUsages/, res(200, { projects: { values: [{ id: '100' }] } })],
      [/rule\/config/, res(200, { values: [], isLast: true })],
      [/workflows\/capabilities/, res(200, { forgeRules: [{ id: KEY, ruleKey: 'forge:workflow-validator', ruleType: 'Validator' }] })],
      [/workflows\/update\/validation/, res(200, { errors: [{ level: 'ERROR', message: 'stop here' }] })],
    ]);
    m.app.mockImplementation(j.handler);
    await g.handleSampleEnableGate(req());
    const sent = j.calls.find((c) => c.path.endsWith('/validation')).body.payload.workflows[0].transitions.find((t) => t.id === '31').validators[0];
    expect(sent).toMatchObject({ ruleKey: 'forge:workflow-validator', parameters: { key: KEY, disabled: 'false' } });
  });

  it('no workflow returned: the manual steps, never a crash', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, res(200, { workflows: [], statuses: STATUSES })],
    ]);
    m.app.mockImplementation(j.handler);
    const out = await g.handleSampleEnableGate(req());
    expect(out).toMatchObject({ on: false, manual: { kind: 'workflow', reason: "Jira didn't return a workflow for GHST." } });
    expect(out.manual.steps).toHaveLength(4);
  });

  it('rule on but the project left out of enforcement: the admin page steps, not the workflow clicks', async () => {
    m.settings = { enforcement: { allProjects: false, projects: ['FAC'] } };
    const wf = workflow({ transitions: [tr('31', 's-done', 'DIRECTED', [rule()]), tr('41', 's-closed', 'GLOBAL', [rule()])] });
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, () => projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, () => res(200, { workflows: [wf], statuses: STATUSES })],
    ]);
    m.app.mockImplementation(j.handler);
    for (const out of [await g.handleSampleEnableGate(req()), await g.handleSampleGateStatus(req())]) {
      expect(out.on).toBe(false);
      expect(out.manual.kind).toBe('enforce');
      expect(out.manual.steps.join(' ')).toMatch(/Ghostline settings/);
      expect(out.manual.steps.join(' ')).not.toMatch(/workflow/i);
    }
    expect(j.calls.some((c) => c.path.includes('/workflows/update'))).toBe(false);
  });

  it('an update Jira finishes in the background reads as pending with Check again, not as a failure', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, () => projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, (b) => (b.workflowNames ? res(200, { workflows: [] }) : res(200, { workflows: [workflow()], statuses: STATUSES }))],
      [/projectUsages/, () => res(200, { projects: { values: [{ id: '100' }] } })],
      [/rule\/config/, () => res(200, { values: [], isLast: true })],
      [/workflows\/capabilities/, () => res(200, { forgeRules: [] })],
      [/workflows\/update\/validation/, () => res(200, { errors: [] })],
      [/workflows\/update$/, () => res(200, { workflows: [], taskId: 'task-9' })],
    ]);
    m.app.mockImplementation(j.handler);
    const out = await g.handleSampleEnableGate(req());
    expect(out).toMatchObject({ on: false, pending: true, added: 2, manual: { kind: 'pending', steps: [] } });
    expect(out.manual.reason).toMatch(/still adding the Done gate to GHST/);
  });

  it('a read-only workflow (Jira default) is left alone', async () => {
    const j = jira([
      [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
      [/^POST \/rest\/api\/3\/workflows$/, readReply(workflow({ isEditable: false }))],
    ]);
    m.app.mockImplementation(j.handler);
    expect((await g.handleSampleEnableGate(req())).manual.reason).toMatch(/read-only default workflow/);
  });
});

describe('sampleTryDone', () => {
  it('asks for consent instead of reporting a missing user grant as a refusal', async () => {
    vi.resetModules();
    vi.doMock('../src/resolvers/sampleData.js', async (importOriginal) => ({
      ...(await importOriginal()),
      loadSampleIssue: async () => ({ key: 'GHST-18', fields: { labels: ['ghostline-sample', 'ghostline-sample-live-02'], project: { key: 'GHST' }, status: { id: '10000', name: 'To Do', statusCategory: { key: 'new' } } } }),
      transitionWithResolution: async () => ({ ok: false, error: 'Authentication required' }),
    }));
    vi.doMock('../src/pipeline/jira.js', async (importOriginal) => ({ ...(await importOriginal()), getState: async () => ({ status: 'baselined' }), getIssue: async () => null }));
    const fresh = await import('../src/resolvers/sampleGate.js');
    const wf = workflow({ transitions: [tr('31', 's-done', 'DIRECTED', [rule()]), tr('41', 's-closed', 'GLOBAL', [rule()])] });
    m.app.mockImplementation(
      jira([
        [/^GET \/rest\/api\/3\/project\/GHST$/, projectReply()],
        [/^POST \/rest\/api\/3\/workflows$/, () => res(200, { workflows: [wf], statuses: STATUSES })],
      ]).handler,
    );
    await expect(fresh.handleSampleTryDone({ payload: { issueKey: 'GHST-18' } })).rejects.toThrow(/Grant Ghostline access/);
    vi.doUnmock('../src/resolvers/sampleData.js');
    vi.doUnmock('../src/pipeline/jira.js');
  });
});
