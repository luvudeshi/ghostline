import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const m = vi.hoisted(() => ({
  user: vi.fn(),
  app: vi.fn(),
  perm: vi.fn(async () => true),
  jira: {
    getIssue: vi.fn(),
    searchJql: vi.fn(async () => []),
    addLabels: vi.fn(async () => {}),
    removeLabels: vi.fn(async () => {}),
    addComment: vi.fn(async () => ({ id: 'app-c' })),
    transitionToDone: vi.fn(async () => ({ ok: true })),
    adfText: (paras) => ({ type: 'doc', version: 1, content: paras }),
  },
  upload: vi.fn(async (key, filename) => ({ id: '900', filename })),
  indexClosed: vi.fn(async ({ issueKey }) => ({ issueKey, indexed: [] })),
  kv: new Map(),
}));

vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k) => m.kv.get(k),
    set: async (k, v) => void m.kv.set(k, JSON.parse(JSON.stringify(v))),
    delete: async (k) => void m.kv.delete(k),
    query: () => {
      let prefix = '';
      const q = {
        where: (_f, cond) => ((prefix = cond.prefix), q),
        limit: () => q,
        cursor: () => q,
        getMany: async () => ({ results: [...m.kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
      };
      return q;
    },
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (prefix) => ({ prefix }) } };
});

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({ value: strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '') });
  const api = { asUser: () => ({ requestJira: m.user }), asApp: () => ({ requestJira: m.app }) };
  // No app identity here: the step that puts the panel on a new sample work item is skipped (it has its own
  // tests in unit.sampleData.pinPanel.test.js), so the call counts below are the create's alone.
  return { default: api, route, asUser: api.asUser, asApp: api.asApp, getAppContext: () => null };
});
vi.mock('../src/pipeline/jira.js', () => m.jira);
vi.mock('../src/pipeline/attachments.js', () => ({
  uploadAttachment: m.upload,
  toMeta: (a) => ({ id: String(a.id), filename: a.filename }),
}));
vi.mock('../src/resolvers/panel.js', async (importOriginal) => ({ ...(await importOriginal()), userHasPermissions: m.perm }));
vi.mock('../src/jobs/recurrenceSweep.js', () => ({ indexClosedIssueWithin: (ms, args) => m.indexClosed(args, ms) }));

const sd = await import('../src/resolvers/sampleData.js');
const plan = await import('../static/audit/src/lib/samplePlan.js');
const { planPhotos, buildManifest, neighbourTag } = await import('../tools/make-sample-placeholders.mjs');
const { SAMPLE_CASES } = await import('../tools/sample-cases.mjs');
const { toSampleCases, caseIdFor } = await import('../tools/import-photos-to-sample.mjs');

const res = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});
const pathOf = (call) => call[0].value;
const ctx = { accountId: 'acc-1' };
const sampleIssue = (over = {}) => ({
  key: 'GHST-1',
  fields: { labels: ['ghostline-sample', 'ghostline-sample-history-01'], status: { name: 'To Do', statusCategory: { key: 'new' } }, attachment: [], comment: { comments: [] }, ...over },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.kv.clear();
  m.user.mockReset();
  // Issue security: the caller sees every work item unless a test hides some (src/security/access.js bulkfetch).
  m.user.mockImplementation(async (path, init) =>
    String(path?.value ?? path).includes('/issue/bulkfetch') ? res(200, { issues: JSON.parse(init.body).issueIdsOrKeys.map((key) => ({ key })) }) : undefined,
  );
  m.app.mockReset();
  m.jira.getIssue.mockReset();
  m.perm.mockResolvedValue(true);
  m.jira.searchJql.mockResolvedValue([]);
  m.jira.transitionToDone.mockResolvedValue({ ok: true });
});

describe('resolver registry', () => {
  it('registers the Done gate resolvers on the audit resolver with the sample ones', () => {
    expect(Object.keys(sd.SAMPLE_RESOLVERS)).toEqual(
      expect.arrayContaining(['sampleCreateProject', 'sampleClose', 'sampleGateStatus', 'sampleEnableGate', 'sampleTryDone']),
    );
  });
});

describe('pure helpers', () => {
  it('validates keys and case ids', () => {
    expect(sd.normalizeProjectKey(' ghst ')).toBe('GHST');
    expect(() => sd.normalizeProjectKey('1AB')).toThrow(/Project keys/);
    expect(sd.normalizeIssueKey('ghst-12')).toBe('GHST-12');
    expect(() => sd.normalizeIssueKey('nope')).toThrow();
    expect(sd.sampleCaseLabel('History-01')).toBe('ghostline-sample-history-01');
    expect(() => sd.sampleCaseLabel('../x')).toThrow();
    expect(sd.caseIdFromLabels(['x', 'ghostline-sample', 'ghostline-sample-live-02'])).toBe('live-02');
    expect(sd.caseIdFromLabels(['ghostline-sample'])).toBeNull();
  });

  it('picks Task, then Bug/Story, never sub-tasks or epics', () => {
    expect(sd.pickIssueType([{ id: '1', name: 'Epic', hierarchyLevel: 1 }, { id: '2', name: 'Story' }, { id: '3', name: 'Task' }]).id).toBe('3');
    expect(sd.pickIssueType([{ id: '9', name: 'Sub-task', subtask: true }, { id: '2', name: 'Story' }]).id).toBe('2');
    expect(sd.pickIssueType([{ id: '7', name: 'Request' }]).id).toBe('7');
    expect(sd.pickIssueType([{ id: '9', name: 'Subtask', subtask: true }])).toBeNull();
  });

  it('builds the create body: sample labels only (ghostline-exempt is added only around the close)', () => {
    const h = sd.sampleIssueBody({ projectKey: 'GHST', issueTypeId: 10001, caseId: 'history-01', kind: 'history', meta: { summary: 'Crack', location: 'L1', assetTag: 'A-1' } });
    // + the contractor who "did" the work (audit: real fix rate per contractor), never ghostline-exempt.
    expect(h.fields.labels).toEqual(['ghostline-sample', 'ghostline-sample-history-01', 'ghostline-contractor-brightline-facilities']);
    expect(sd.sampleIssueBody({ projectKey: 'GHST', issueTypeId: 1, caseId: 'x-1', meta: { contractor: 'acme-roofing' } }).fields.labels).toContain('ghostline-contractor-acme-roofing');
    expect(h.fields.issuetype).toEqual({ id: '10001' });
    expect(JSON.stringify(h.fields.description)).toContain('A-1');
    const l = sd.sampleIssueBody({ projectKey: 'GHST', issueTypeId: 1, caseId: 'live-01', kind: 'live', meta: { summary: 'x' } });
    expect(l.fields.labels).not.toContain('ghostline-exempt');
  });

  it('classifies project-create errors by field, not by message text', () => {
    expect(sd.classifyProjectCreateError(400, { errors: { projectKey: 'A project with that project key already exists.' } })).toBe('abort');
    expect(sd.classifyProjectCreateError(403, {})).toBe('abort');
    expect(sd.classifyProjectCreateError(400, { errors: { projectName: 'A project with that name already exists.' } })).toBe('rename');
    expect(sd.classifyProjectCreateError(400, { errors: { projectTemplateKey: 'Project template key is invalid' } })).toBe('next-template');
    expect(sd.classifyProjectCreateError(400, { errors: { projectTypeKey: 'Invalid project type key' } })).toBe('next-template');
    expect(sd.classifyProjectCreateError(400, { errorMessages: ['The project template key is not valid'] })).toBe('next-template');
  });

  it('picks a resolution for the Done transition when its screen has the field', () => {
    expect(sd.resolutionFieldFor({ fields: {} })).toBeNull();
    expect(sd.resolutionFieldFor({ fields: { resolution: { allowedValues: [{ id: '1', name: "Won't Do" }, { id: '2', name: 'Done' }] } } })).toEqual({ id: '2' });
    expect(sd.resolutionFieldFor({ fields: { resolution: {} } })).toEqual({ name: 'Done' });
  });

  it('summarizes an existing sample issue for idempotent re-runs', () => {
    const s = sd.summarizeSampleIssue(
      sampleIssue({ status: { name: 'Done', statusCategory: { key: 'done' } }, attachment: [{ filename: 'before-history-01.jpg' }, { filename: 'after-history-01.jpg' }], comment: { total: 2, comments: [] } }),
    );
    expect(s).toMatchObject({ issueKey: 'GHST-1', caseId: 'history-01', done: true, hasBefore: true, hasAfter: true, commentCount: 2 });
  });
});

describe('sampleCreateProject', () => {
  const create = sd.SAMPLE_RESOLVERS.sampleCreateProject;

  it('reuses an existing project', async () => {
    m.user.mockResolvedValueOnce(res(200, { id: '100', key: 'GHST', name: 'Demo' }));
    const r = await create({ payload: {}, context: ctx });
    expect(r).toEqual({ project: { id: '100', key: 'GHST', name: 'Demo', style: null }, created: false });
  });

  it('refuses without Jira admin and tells the user to pick a project', async () => {
    m.user.mockResolvedValueOnce(res(404, {})).mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: false } } }));
    const r = await create({ payload: { projectKey: 'GHST' }, context: ctx });
    expect(r.error).toMatch(/administrator.*Select an existing project/);
    expect(plan.isTransient(new Error(r.error))).toBe(false);
  });

  it('creates a company-managed project led by the caller, falling back to team-managed', async () => {
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockResolvedValueOnce(res(400, { errorMessages: ['Template not available'] }))
      .mockResolvedValueOnce(res(201, { id: '200', key: 'GHST' }));
    const r = await create({ payload: { projectKey: 'GHST', name: 'Ghostline Sample' }, context: ctx });
    expect(r).toMatchObject({ created: true, project: { key: 'GHST', style: 'team-managed' } });
    const bodies = m.user.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(c[1].body));
    expect(bodies[0]).toMatchObject({ key: 'GHST', leadAccountId: 'acc-1', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic' });
    expect(bodies[1].projectTemplateKey).toBe('com.pyxis.greenhopper.jira:gh-simplified-agility-kanban');
  });

  it('tries the next template when the error is about the template key (not the project key)', async () => {
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockResolvedValueOnce(res(400, { errors: { projectTemplateKey: 'The project template key is invalid.' } }))
      .mockResolvedValueOnce(res(400, { errors: { projectTypeKey: 'Invalid project type key: software' } }))
      .mockResolvedValueOnce(res(201, { id: '300', key: 'GHST' }));
    const r = await create({ payload: { projectKey: 'GHST' }, context: ctx });
    expect(r).toMatchObject({ created: true, project: { style: 'business' } });
  });

  it('aborts on a real project-key clash, retries once with a new name on a name clash', async () => {
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockResolvedValueOnce(res(400, { errors: { projectName: 'A project with that name already exists.' } }))
      .mockResolvedValueOnce(res(400, { errors: { projectKey: 'Project key GHST is already in use.' } }))
      .mockResolvedValueOnce(res(404, {}));
    const r = await create({ payload: { projectKey: 'GHST', name: 'Demo' }, context: ctx });
    expect(r.error).toMatch(/Jira didn't create project GHST \(Project key GHST is already in use\.\)/);
    const bodies = m.user.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(c[1].body));
    expect(bodies.map((b) => b.name)).toEqual(['Demo', 'Demo (GHST)']);
  });

  it('hands back resume state instead of starting a POST late in the 25 s budget', async () => {
    const now = vi.spyOn(Date, 'now');
    let t = 0;
    now.mockImplementation(() => t);
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockImplementationOnce(async () => {
        t = 9000; // slow failing POST
        return res(400, { errors: { projectTemplateKey: 'not available' } });
      })
      .mockResolvedValueOnce(res(404, {}));
    const r = await create({ payload: { projectKey: 'GHST' }, context: ctx });
    expect(r).toMatchObject({ pending: true, resume: { templateIndex: 1, attempt: 0 } });
    expect(m.user.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1);
    // The browser calls again with the resume state: it continues at template 2.
    t = 0;
    m.user.mockReset();
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockResolvedValueOnce(res(201, { id: '9', key: 'GHST' }));
    const r2 = await create({ payload: { projectKey: 'GHST', resume: r.resume }, context: ctx });
    expect(r2).toMatchObject({ created: true, project: { style: 'team-managed' } });
    now.mockRestore();
  });

  it('returns a clear error when every attempt fails', async () => {
    m.user
      .mockResolvedValueOnce(res(404, {}))
      .mockResolvedValueOnce(res(200, { permissions: { ADMINISTER: { havePermission: true } } }))
      .mockResolvedValue(res(400, { errorMessages: ['Bad template'] }));
    m.app.mockResolvedValue(res(400, { errorMessages: ['Bad template'] }));
    const r = await create({ payload: { projectKey: 'GHST' }, context: ctx });
    expect(r.error).toMatch(/Jira didn't create project GHST.*Select an existing project/);
    expect(plan.isTransient(new Error(r.error))).toBe(false);
  });

  it('needs the caller account id', async () => {
    expect((await create({ payload: {}, context: {} })).error).toBe("Ghostline couldn't tell who you are in Jira. Reload the page and try again.");
  });
});

describe('sampleCreateIssue', () => {
  const createIssue = sd.SAMPLE_RESOLVERS.sampleCreateIssue;
  const payload = { projectKey: 'GHST', caseId: 'history-01', kind: 'history', meta: { summary: 'Crack in wall' } };

  it('recovers its own timed-out create through the case label (pending mapping, created since)', async () => {
    const at = Date.now() - 50_000; // the create started 50s ago and never wrote its key
    m.kv.set('sample:GHST:history-01', { pending: true, at });
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({ created: new Date(at + 2_000).toISOString() })]);
    const r = await createIssue({ payload, context: ctx });
    expect(r).toMatchObject({ issueKey: 'GHST-1', created: false });
    expect(m.jira.searchJql.mock.calls[0][0]).toContain('labels = "ghostline-sample-history-01"');
    expect(m.jira.searchJql.mock.calls[0][1]).toContain('created');
    expect(m.user).not.toHaveBeenCalled();
    expect(m.kv.get('sample:GHST:history-01')).toMatchObject({ issueKey: 'GHST-1' });
  });

  it('security: never adopts a work item someone else labelled as a sample (no pending create of its own)', async () => {
    // Anyone can add the case label to a work item; without our own pending create it is not ours.
    m.jira.searchJql.mockImplementation(async () => [sampleIssue({ created: new Date().toISOString() })]);
    onTestFinished(() => m.jira.searchJql.mockImplementation(async () => []));
    m.user.mockResolvedValueOnce(res(200, { values: [{ id: '6', name: 'Task' }] })).mockResolvedValueOnce(res(201, { key: 'GHST-7', id: '1007' }));
    const r = await createIssue({ payload, context: ctx });
    expect(r).toMatchObject({ issueKey: 'GHST-7', created: true });
    expect(m.kv.get('sample:GHST:history-01')).toMatchObject({ issueKey: 'GHST-7' });
    // So the labelled work item stays outside every sample step (no app-authored upload).
    m.jira.getIssue.mockResolvedValue({ ...sampleIssue(), fields: { ...sampleIssue().fields, project: { key: 'GHST' } } });
    const att = await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'after-x.jpg', base64: 'eA==', mimeType: 'image/jpeg', asTechnician: true } });
    expect(att.error).toMatch(/not a Ghostline sample/);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('security: a pending create does not adopt a labelled work item older than that create', async () => {
    const at = Date.now() - 50_000;
    for (const created of [new Date(at - 61_000).toISOString(), '2026-01-01T00:00:00.000+0000', undefined, 'not a date']) {
      m.kv.clear();
      m.user.mockReset();
      m.kv.set('sample:GHST:history-01', { pending: true, at });
      m.jira.searchJql.mockResolvedValueOnce([sampleIssue({ created })]);
      m.user.mockResolvedValueOnce(res(200, { values: [{ id: '6', name: 'Task' }] })).mockResolvedValueOnce(res(201, { key: 'GHST-8', id: '1008' }));
      const r = await createIssue({ payload, context: ctx });
      expect(r, String(created)).toMatchObject({ issueKey: 'GHST-8', created: true });
      expect(m.kv.get('sample:GHST:history-01'), String(created)).toMatchObject({ issueKey: 'GHST-8' });
    }
  });

  it('a pending create picks its own recent work item over an older hand-labelled one', async () => {
    const at = Date.now() - 50_000;
    m.kv.set('sample:GHST:history-01', { pending: true, at });
    m.jira.searchJql.mockResolvedValueOnce([
      { ...sampleIssue({ created: '2026-01-01T00:00:00.000+0000' }), key: 'GHST-1' },
      { ...sampleIssue({ created: new Date(at + 1_000).toISOString() }), key: 'GHST-30', id: '1030' },
    ]);
    const r = await createIssue({ payload, context: ctx });
    expect(r).toMatchObject({ issueKey: 'GHST-30', created: false });
    expect(m.kv.get('sample:GHST:history-01')).toMatchObject({ issueKey: 'GHST-30', id: '1030' });
    expect(m.user).not.toHaveBeenCalled();
  });

  it('still waits for a create in flight when the only label hit is not its own', async () => {
    m.kv.set('sample:GHST:history-01', { pending: true, at: Date.now() });
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({ created: '2026-01-01T00:00:00.000+0000' })]);
    const r = await createIssue({ payload, context: ctx });
    expect(r.error).toMatch(/still being created/);
    expect(m.user).not.toHaveBeenCalled();
    expect(m.kv.get('sample:GHST:history-01')).toMatchObject({ pending: true });
  });

  it('creates the work item as the user with the picked work type', async () => {
    m.user.mockResolvedValueOnce(res(200, { issueTypes: [{ id: '5', name: 'Epic', hierarchyLevel: 1 }, { id: '6', name: 'Task' }] })).mockResolvedValueOnce(res(201, { key: 'GHST-7' }));
    const r = await createIssue({ payload, context: ctx });
    expect(r).toMatchObject({ issueKey: 'GHST-7', created: true, issueType: 'Task' });
    const body = JSON.parse(m.user.mock.calls[1][1].body);
    expect(body.fields.issuetype).toEqual({ id: '6' });
    expect(body.fields.labels).toEqual(['ghostline-sample', 'ghostline-sample-history-01', 'ghostline-contractor-brightline-facilities']);
    expect(m.kv.get('sample:GHST:history-01')).toMatchObject({ issueKey: 'GHST-7' });
  });

  it('finds the issue it created through the KVS mapping even when JQL has not caught up', async () => {
    m.kv.set('sample:GHST:history-01', { issueKey: 'GHST-7', id: '1007' });
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue({}));
    const r = await createIssue({ payload, context: ctx });
    expect(r).toMatchObject({ issueKey: 'GHST-1', created: false });
    expect(m.jira.searchJql).not.toHaveBeenCalled();
    expect(m.user).not.toHaveBeenCalled();
  });

  it('does not race a create that is still in flight', async () => {
    m.kv.set('sample:GHST:history-01', { pending: true, at: Date.now() });
    const r = await createIssue({ payload, context: ctx });
    expect(r.error).toMatch(/still being created.*Temporarily/);
    expect(plan.isTransient(new Error(r.error))).toBe(true);
    expect(m.user).not.toHaveBeenCalled();
  });

  it('never creates an unlabelled issue when the create screen lacks Labels', async () => {
    m.user
      .mockResolvedValueOnce(res(200, { values: [{ id: '6', name: 'Task' }] }))
      .mockResolvedValueOnce(res(400, { errors: { labels: "Field 'labels' cannot be set" } }));
    const r = await createIssue({ payload, context: ctx });
    expect(r.error).toMatch(/Labels field/);
    expect(m.user.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1);
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.kv.has('sample:GHST:history-01')).toBe(false);
  });

  it('falls back to the app when the user call is forbidden', async () => {
    m.user.mockResolvedValue(res(403, {}));
    m.app.mockResolvedValueOnce(res(200, { issueTypes: [{ id: '6', name: 'Task' }] })).mockResolvedValueOnce(res(201, { key: 'GHST-9' }));
    expect((await createIssue({ payload, context: ctx })).issueKey).toBe('GHST-9');
  });

  it('checks CREATE_ISSUES permission and meta', async () => {
    expect((await createIssue({ payload: { ...payload, meta: {} }, context: ctx })).error).toMatch(/has no title/);
    m.perm.mockResolvedValueOnce(false);
    expect((await createIssue({ payload, context: ctx })).error).toMatch(/can't create/);
  });
});

describe('sampleAttach / sampleComment / sampleClose', () => {
  const small = Buffer.from('jpeg-bytes').toString('base64');
  // The installer created GHST-1 for history-01 (KVS mapping written by sampleCreateIssue).
  beforeEach(() => m.kv.set('sample:GHST:history-01', { issueKey: 'GHST-1', id: '1', at: 1 }));

  it('security F3: a relabelled real work item (not in the installer mapping) is never touched', async () => {
    m.kv.clear();
    m.jira.getIssue.mockResolvedValue({ key: 'FAC-40', fields: { labels: ['ghostline-sample', 'ghostline-sample-history-01'], project: { key: 'FAC' }, status: { statusCategory: { key: 'indeterminate' } } } });
    for (const fn of ['sampleClose', 'sampleComment', 'sampleAttach']) {
      const r = await sd.SAMPLE_RESOLVERS[fn]({ payload: { issueKey: 'FAC-40', text: 'x', filename: 'after-x.jpg', base64: small, mimeType: 'image/jpeg' } });
      expect(r.error, fn).toMatch(/not a Ghostline sample/);
    }
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.app).not.toHaveBeenCalled();
  });

  it('security F3: closing a sample needs Administer Projects and refuses an item Ghostline already judged', async () => {
    m.jira.getIssue.mockResolvedValue(sampleIssue());
    m.perm.mockImplementation(async (_scope, perms) => !perms.includes('ADMINISTER_PROJECTS'));
    // Not a Jira admin either (a real answer, not a failed request): still refused (#464).
    m.user.mockImplementation(async (path) =>
      String(path?.value ?? path).startsWith('/rest/api/3/mypermissions') ? res(200, { permissions: { ADMINISTER: { havePermission: false } } }) : undefined,
    );
    let r = await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } });
    expect(r.error).toMatch(/Administer Projects/);
    m.perm.mockResolvedValue(true);
    m.jira.getState = vi.fn(async () => ({ status: 'fail', verdict: { verdict: 'fail' } }));
    r = await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } });
    expect(r.error).toMatch(/already has a Ghostline verdict/);
    delete m.jira.getState;
    expect(m.jira.addLabels).not.toHaveBeenCalled();
  });

  it('#464: a Jira admin without Administer Projects on the sample project can still close a sample', async () => {
    m.jira.getIssue.mockResolvedValue(sampleIssue());
    m.perm.mockImplementation(async (_scope, perms) => !perms.includes('ADMINISTER_PROJECTS'));
    m.user.mockImplementation(async (path) =>
      String(path?.value ?? path).startsWith('/rest/api/3/mypermissions') ? res(200, { permissions: { ADMINISTER: { havePermission: true } } }) : undefined,
    );
    m.app.mockResolvedValue(res(204, {}));
    const r = await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } });
    expect(r.error ?? '').not.toMatch(/Administer Projects/); // past the permission check
    expect(m.jira.addLabels).toHaveBeenCalled(); // and on to closing it
  });

  it('only touches ghostline-sample work items', async () => {
    m.jira.getIssue.mockResolvedValueOnce({ key: 'FAC-1', fields: { labels: [] } });
    const r = await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'FAC-1', filename: 'before-x.jpg', base64: small, mimeType: 'image/jpeg' } });
    expect(r.error).toMatch(/not a Ghostline sample/);
  });

  it('skips a file that is already attached', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue({ attachment: [{ id: 5, filename: 'before-history-01.jpg' }] }));
    const r = await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'before-history-01.jpg', base64: small, mimeType: 'image/jpeg' } });
    expect(r).toEqual({ attachment: { id: '5', filename: 'before-history-01.jpg' }, uploaded: false });
  });

  it('uploads the before photo as the user and the after photo as the app (technician)', async () => {
    m.jira.getIssue.mockResolvedValue(sampleIssue());
    m.user.mockResolvedValueOnce(res(200, [{ id: '77', filename: 'before-history-01.jpg' }]));
    const b = await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'before-history-01.jpg', base64: small, mimeType: 'image/jpeg' } });
    expect(b).toMatchObject({ uploaded: true, attachment: { id: '77' } });
    expect(pathOf(m.user.mock.calls[0])).toBe('/rest/api/3/issue/GHST-1/attachments');
    expect(m.user.mock.calls[0][1].headers['X-Atlassian-Token']).toBe('no-check');
    const a = await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'after-history-01.jpg', base64: small, mimeType: 'image/jpeg', asTechnician: true } });
    expect(a.uploaded).toBe(true);
    expect(m.upload).toHaveBeenCalledWith('GHST-1', 'after-history-01.jpg', expect.any(Buffer), 'image/jpeg');
  });

  it('rejects oversize and non-image uploads', async () => {
    m.jira.getIssue.mockResolvedValue(sampleIssue());
    const big = Buffer.alloc(600 * 1024, 1).toString('base64');
    expect((await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'a.jpg', base64: big, mimeType: 'image/jpeg' } })).error).toMatch(/too large/);
    expect((await sd.SAMPLE_RESOLVERS.sampleAttach({ payload: { issueKey: 'GHST-1', filename: 'a.exe', base64: small } })).error).toBe('Sample photos must be JPEG, PNG or WebP files.');
  });

  it('comments as the user once', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue());
    m.user.mockResolvedValueOnce(res(201, { id: 'c9' }));
    expect(await sd.SAMPLE_RESOLVERS.sampleComment({ payload: { issueKey: 'GHST-1', text: 'Replaced the tile.' }, context: ctx })).toEqual({ commentId: 'c9', added: true, as: 'user' });
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced the tile.' }] }] };
    const withComment = sampleIssue({ comment: { comments: [{ id: 'c9', author: { accountId: 'acc-1', accountType: 'atlassian' }, body }] } });
    m.jira.getIssue.mockResolvedValueOnce(withComment);
    expect(await sd.SAMPLE_RESOLVERS.sampleComment({ payload: { issueKey: 'GHST-1', text: 'Replaced the tile.' }, context: ctx })).toEqual({ commentId: 'c9', added: false });
  });

  it('never posts the claim as the app, and ignores an app-authored copy when deduplicating', async () => {
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced the tile.' }] }] };
    m.jira.getIssue.mockResolvedValue(sampleIssue({ comment: { comments: [{ id: 'a1', author: { accountId: 'app-1', accountType: 'app' }, body }] } }));
    m.user.mockResolvedValueOnce(res(201, { id: 'c10' }));
    expect(await sd.SAMPLE_RESOLVERS.sampleComment({ payload: { issueKey: 'GHST-1', text: 'Replaced the tile.' }, context: ctx })).toMatchObject({ commentId: 'c10', added: true });
    m.user.mockResolvedValueOnce(res(403, { errorMessages: ['No permission'] }));
    const r = await sd.SAMPLE_RESOLVERS.sampleComment({ payload: { issueKey: 'GHST-1', text: 'Replaced the tile.' }, context: ctx });
    expect(r.error).toMatch(/^Ghostline couldn't post the resolution comment on GHST-1 as you \(.*No permission.*\)\. Grant Ghostline access when Jira asks, and check you have the Add comments permission\.$/);
    expect(m.app).not.toHaveBeenCalled();
  });

  const doneTransitions = (fields = {}) => res(200, { transitions: [{ id: '31', to: { statusCategory: { key: 'done' } }, fields }] });

  it('closes through the gate with ghostline-exempt (only around the transition) and sets a resolution', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue()).mockResolvedValueOnce({ key: 'GHST-1', fields: { resolutiondate: '2026-12-01T10:00:00.000+0000' } });
    m.app.mockResolvedValueOnce(doneTransitions({ resolution: { allowedValues: [{ id: '10000', name: 'Done' }] } })).mockResolvedValueOnce(res(204));
    expect(await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } })).toEqual({ ok: true });
    expect(pathOf(m.app.mock.calls[0])).toBe('/rest/api/3/issue/GHST-1/transitions?expand=transitions.fields');
    expect(JSON.parse(m.app.mock.calls[1][1].body)).toEqual({ transition: { id: '31' }, fields: { resolution: { id: '10000' } } });
    expect(m.jira.addLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
    expect(m.jira.removeLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
    expect(m.jira.addLabels.mock.invocationCallOrder[0]).toBeLessThan(m.app.mock.invocationCallOrder[1]);
    expect(m.app.mock.invocationCallOrder[1]).toBeLessThan(m.jira.removeLabels.mock.invocationCallOrder[0]);
    // The app's own Done transition never reaches the issue-updated trigger: its photos are indexed here.
    expect(m.indexClosed).toHaveBeenCalledWith({ issueKey: 'GHST-1' }, expect.any(Number));
  });

  it('warns when Done left no resolution (the audit would not see it)', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue()).mockResolvedValueOnce({ key: 'GHST-1', fields: { resolutiondate: null } });
    m.app.mockResolvedValueOnce(doneTransitions()).mockResolvedValueOnce(res(204));
    const r = await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } });
    expect(r).toMatchObject({ ok: true, warning: expect.stringMatching(/resolution/) });
    expect(JSON.parse(m.app.mock.calls[1][1].body)).toEqual({ transition: { id: '31' } });
  });

  it('still removes the exempt label when the transition fails', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue({ labels: ['ghostline-sample', 'ghostline-sample-history-01', 'ghostline-exempt'] }));
    m.app.mockResolvedValueOnce(doneTransitions()).mockResolvedValueOnce(res(400, { errorMessages: ['Resolution is required'] }));
    m.user.mockResolvedValueOnce(res(200, { transitions: [] }));
    const r = await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } });
    expect(r.error).toMatch(/Ghostline couldn't move GHST-1 to Done: Resolution is required/);
    expect(m.indexClosed).not.toHaveBeenCalled();
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.jira.removeLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
  });

  it('is a no-op on an issue that is already Done', async () => {
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue({ status: { statusCategory: { key: 'done' } } })).mockResolvedValueOnce({ key: 'GHST-1', fields: { resolutiondate: '2026-12-01' } });
    expect(await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } })).toEqual({ ok: true, alreadyDone: true });
    expect(m.app).not.toHaveBeenCalled();
  });
});

describe('sampleStatus', () => {
  it('lists existing sample work items', async () => {
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({ attachment: [{ filename: 'before-history-01.jpg' }] })]);
    const r = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } });
    expect(r.exists).toBe(true);
    expect(r.issues[0]).toMatchObject({ issueKey: 'GHST-1', caseId: 'history-01', hasBefore: true, hasAfter: false, done: false });
    expect(m.jira.searchJql.mock.calls[0][0]).toBe('project = "GHST" AND labels = ghostline-sample ORDER BY created ASC');
  });

  it('includes (and refreshes) installer-created issues the search index has not caught up with', async () => {
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.kv.set('sample:GHST:history-02', { issueKey: 'GHST-2', id: '1002' });
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({})]);
    m.jira.getIssue.mockResolvedValueOnce({ key: 'GHST-2', id: '1002', fields: { labels: ['ghostline-sample', 'ghostline-sample-history-02'], status: { name: 'Done', statusCategory: { key: 'done' } } } });
    const r = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } });
    expect(r.issues.map((i) => [i.caseId, i.done])).toEqual([['history-01', false], ['history-02', true]]);
  });

  it('security: leaves out sample work items, and a live verdict, the caller cannot see (issue security)', async () => {
    m.kv.set('guide:liveverdict:GHST', { items: [{ issueKey: 'GHST-2', verdict: 'fail', at: 't2' }] });
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({}), sampleIssue({ summary: 'Restricted', labels: ['ghostline-sample', 'ghostline-sample-live-02'] })].map((it, i) => ({ ...it, key: `GHST-${i + 1}` })));
    m.user.mockImplementationOnce(async (path, init) => res(200, { issues: JSON.parse(init.body).issueIdsOrKeys.filter((k) => k !== 'GHST-2').map((key) => ({ key })) }));
    const r = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } });
    expect(r.issues.map((i) => i.issueKey)).toEqual(['GHST-1']);
    expect(r.liveVerdict).toBeNull();
  });

  it('returns the newest live verdict for the guide, but not to an index-only check', async () => {
    m.kv.set('guide:liveverdict:GHST', { items: [{ issueKey: 'GHST-17', verdict: 'pass', at: 't1' }, { issueKey: 'GHST-18', verdict: 'fail', at: 't2' }] });
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({})]);
    const r = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } });
    expect(r.liveVerdict).toEqual({ issueKey: 'GHST-18', verdict: 'fail', at: 't2' });
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({})]);
    const idx = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST', indexOnly: true } });
    expect(idx).not.toHaveProperty('liveVerdict');
    m.kv.delete('guide:liveverdict:GHST');
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.jira.searchJql.mockResolvedValueOnce([sampleIssue({})]);
    expect((await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } })).liveVerdict).toBe(null);
  });

  it("adds Ghostline's status to open live samples, so the guide can skip one that already passes", async () => {
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    const open = (key, caseId) => sampleIssue({ labels: ['ghostline-sample', `ghostline-sample-${caseId}`] });
    m.jira.searchJql.mockResolvedValueOnce([
      { ...open('GHST-1', 'history-01'), key: 'GHST-1' },
      { ...open('GHST-18', 'live-02'), key: 'GHST-18' },
      { ...open('GHST-20', 'live-04'), key: 'GHST-20' },
    ]);
    m.jira.getState = vi.fn(async (k) => (k === 'GHST-18' ? { status: 'override_pass' } : null));
    try {
      const r = await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } });
      expect(r.issues.map((i) => [i.issueKey, i.ghostStatus])).toEqual([
        ['GHST-1', undefined],
        ['GHST-18', 'override_pass'],
        ['GHST-20', null],
      ]);
      expect(m.jira.getState.mock.calls.map((c) => c[0]).sort()).toEqual(['GHST-18', 'GHST-20']);
    } finally {
      delete m.jira.getState;
    }
  });

  it('#361 refuses a project the user can read but not browse, in the shared words', async () => {
    m.user.mockResolvedValueOnce(res(200, { id: '1', key: 'GHST', name: 'Demo' }));
    m.perm.mockResolvedValueOnce(false);
    expect((await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } })).error).toBe("Project GHST wasn't found, or you don't have access to it.");
  });

  it('reports a missing project without throwing', async () => {
    m.user.mockResolvedValueOnce(res(404, {}));
    expect(await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: 'GHST' } })).toEqual({ projectKey: 'GHST', exists: false, project: null, issues: [] });
    expect((await sd.SAMPLE_RESOLVERS.sampleStatus({ payload: { projectKey: '' } })).error).toBeTruthy();
  });
});

describe('installer planning (static/audit/src/lib/samplePlan.js)', () => {
  const cases = [
    { id: 'history-01', kind: 'history', meta: { summary: 'a' }, before: 'sample/history-01/before.jpg', after: 'sample/history-01/after.jpg' },
    { id: 'live-01', kind: 'live', meta: { summary: 'b' }, before: 'sample/live-01/before.jpg', after: 'sample/live-01/after.jpg' },
    { id: 'history-02', kind: 'history', meta: { summary: 'c' }, before: 'sample/history-02/before.jpg', after: 'sample/history-02/after.jpg' },
  ];

  it('plans every step for a fresh project, history first', () => {
    const p = plan.planInstall(cases, []);
    expect(p.map((x) => x.case.id)).toEqual(['history-01', 'history-02', 'live-01']);
    expect(p[0].steps).toEqual(['create', 'before', 'wait', 'after', 'comment', 'close']);
    expect(p[2].steps).toEqual(['create', 'before']);
    expect(plan.planTotals(p)).toMatchObject({ cases: 3, steps: 14, skipped: 0 });
  });

  it('skips what already exists (idempotent re-run)', () => {
    const existing = [
      { caseId: 'history-01', issueKey: 'G-1', done: true, hasBefore: true, hasAfter: true },
      { caseId: 'history-02', issueKey: 'G-2', done: false, hasBefore: true, hasAfter: false },
      { caseId: 'live-01', issueKey: 'G-3', hasBefore: true },
    ];
    const p = plan.planInstall(cases, existing);
    expect(p.map((x) => x.steps)).toEqual([[], ['wait', 'after', 'comment', 'close'], []]);
    expect(p[1].issueKey).toBe('G-2');
    expect(plan.planTotals(p).skipped).toBe(2);
    expect(plan.planInstall(cases, [], { live: false }).map((x) => x.case.id)).toEqual(['history-01', 'history-02']);
  });

  it('classifies transient errors by whole tokens, not substrings', () => {
    for (const msg of ['429 Too Many Requests', 'Invocation timed out', 'HTTP 503', 'Could not reach Ghostline (sampleAttach).', 'Could not reach Ghostline. Try again in a moment.', 'Rate limited', 'socket hang up', 'Temporarily busy, retrying.'])
      expect(plan.isTransient(new Error(msg)), msg).toBe(true);
    for (const msg of ['Photo is too large (max 500 KB)', 'Please use a separate project', 'Could not generate the thumbnail', 'moderate', 'Field accurate is invalid'])
      expect(plan.isTransient(new Error(msg)), msg).toBe(false);
  });

  it('does not retry a project failure that tells the user to select an existing project, even with a 503 or a timeout in it', () => {
    for (const msg of [
      "Jira didn't create project GHST: HTTP 503; timed out. Select an existing project instead (any project where you can create work items).",
      "Jira didn't create project GHST (Rate limited). Select an existing project instead (any project where you can create work items).",
      'Jira is taking too long to create project GHST. Try again, or select an existing project.',
    ])
      expect(plan.isTransient(new Error(msg)), msg).toBe(false);
  });

  it('retries only transient errors', async () => {
    let n = 0;
    const wait = vi.fn(async () => {});
    await expect(plan.withRetry(async () => (++n < 3 ? Promise.reject(new Error('429 Too Many Requests')) : 'ok'), { wait })).resolves.toBe('ok');
    expect(wait).toHaveBeenCalledTimes(2);
    n = 0;
    await expect(plan.withRetry(async () => (++n, Promise.reject(new Error("You don't have permission"))), { wait })).rejects.toThrow(/permission/);
    expect(n).toBe(1);
  });

  it('limits concurrency and honours stop', async () => {
    let inFlight = 0;
    let peak = 0;
    const seen = [];
    await plan.runPool([1, 2, 3, 4, 5, 6], 3, async (x) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      seen.push(x);
      inFlight--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const done = [];
    let stop = false;
    await plan.runPool([1, 2, 3, 4], 1, async (x) => {
      done.push(x);
      if (x === 2) stop = true;
    }, () => stop);
    expect(done).toEqual([1, 2]);
  });

  it('names uploads so the photo classifier sees before/after, and base64-encodes bytes', () => {
    expect(plan.sampleFilename('history-01', 'after', 'sample/history-01/after.jpeg')).toBe('after-history-01.jpg');
    expect(plan.sampleFilename('x', 'before', 'a.png')).toBe('before-x.png');
    expect(plan.mimeFor('a.png')).toBe('image/png');
    expect(plan.bytesToBase64(new Uint8Array([104, 105]))).toBe('aGk=');
    expect(plan.formatElapsed(83000)).toBe('1:23');
    expect(plan.validProjectKey('GHST')).toBe(true);
    expect(plan.validProjectKey('g')).toBe(false);
  });

  it('parses the manifest and rejects an empty one', () => {
    expect(() => plan.parseManifest({ cases: [] })).toThrow(/empty/);
    const p = plan.parseManifest({ source: 'photos', cases: [{ id: 'a', meta: { summary: 's', history: true }, before: 'b.jpg' }, { id: 'bad' }] });
    expect(p).toEqual({ source: 'photos', cases: [{ id: 'a', kind: 'history', scenario: null, meta: { summary: 's', history: true }, before: 'b.jpg', after: null }] });
  });
});

describe('bundled sample set (static/audit/public/sample)', () => {
  const dir = path.resolve(__dirname, '..', 'static', 'audit', 'public', 'sample');
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const file = (rel) => path.join(dir, '..', rel);

  it('has every photo, each small enough for one invoke call', () => {
    expect(manifest.cases.length).toBeGreaterThanOrEqual(20);
    for (const c of manifest.cases) {
      for (const rel of [c.before, c.after].filter(Boolean)) {
        expect(existsSync(file(rel)), rel).toBe(true);
        expect(statSync(file(rel)).size, rel).toBeLessThanOrEqual(300 * 1024);
      }
      expect(c.meta.summary).toBeTruthy();
      if (c.kind === 'history') expect(c.meta.resolutionComment, c.id).toBeTruthy();
    }
    const kinds = manifest.cases.map((c) => c.kind);
    expect(kinds.lastIndexOf('history')).toBeLessThan(kinds.indexOf('live'));
  });

  it('reused / identical cases really are byte-identical; other pairs differ', () => {
    const byId = new Map(manifest.cases.map((c) => [c.id, c]));
    for (const c of manifest.cases) {
      const after = c.after && readFileSync(file(c.after));
      if (!after) continue;
      if (c.meta.reuseAfterFrom) expect(after.equals(readFileSync(file(byId.get(c.meta.reuseAfterFrom).after))), c.id).toBe(true);
      else if (c.scenario === 'identical') expect(after.equals(readFileSync(file(c.before))), c.id).toBe(true);
      else expect(after.equals(readFileSync(file(c.before))), c.id).toBe(false);
    }
  });

  it('photo hashes keep unrelated tickets apart (no false "reused" / "came back" / "identical")', async () => {
    const { dhash, hamming } = await import('../src/pipeline/hash.js');
    const H = new Map();
    for (const c of manifest.cases) {
      H.set(`${c.id}/before`, await dhash(readFileSync(file(c.before))));
      if (c.after) H.set(`${c.id}/after`, await dhash(readFileSync(file(c.after))));
    }
    const byId = new Map(manifest.cases.map((c) => [c.id, c]));
    const related = (a, b) => a.meta.recurrenceOf === b.id || b.meta.recurrenceOf === a.id;
    const reusePair = (a, b) => a.meta.reuseAfterFrom === b.id || b.meta.reuseAfterFrom === a.id;
    const problems = [];
    for (const [ka, ha] of H) {
      const [ida, wa] = ka.split('/');
      for (const [kb, hb] of H) {
        const [idb, wb] = kb.split('/');
        if (ida >= idb) continue;
        const a = byId.get(ida);
        const b = byId.get(idb);
        const d = hamming(ha, hb);
        if (wa === 'before' && wb === 'before' && !related(a, b) && d <= 18) problems.push(`${ka}~${kb}=${d} (unrelated befores)`);
        if (wa === 'after' || wb === 'after') {
          // A reused after is the source's after: it matches the source's photos by design.
          const intendedReuse = reusePair(a, b);
          // The came-back ticket's before photo is meant to match the earlier ticket's repair photo.
          const recurrenceBefore = related(a, b) && wa !== wb && (byId.get(wa === 'before' ? ida : idb).meta.recurrenceOf);
          if (!intendedReuse && !recurrenceBefore && d <= 12) problems.push(`${ka}~${kb}=${d} (after vs other ticket)`);
        }
      }
    }
    for (const c of manifest.cases) {
      if (!c.after) continue;
      const d = hamming(H.get(`${c.id}/before`), H.get(`${c.id}/after`));
      if (['pass', 'fail', 'wrong-place', 'recurrence', 'uncertain'].includes(c.scenario) && d <= 8) problems.push(`${c.id} before~after=${d}`);
      if (c.meta.recurrenceOf) {
        const d2 = hamming(H.get(`${c.id}/before`), H.get(`${c.meta.recurrenceOf}/after`));
        if (d2 > 18) problems.push(`${c.id} before vs ${c.meta.recurrenceOf}/after=${d2} (recurrence not a candidate)`);
      }
    }
    expect(problems).toEqual([]);
  }, scaled(60000));

  it('wrong-place after photos show a different asset plate', () => {
    for (const p of planPhotos(SAMPLE_CASES)) {
      const c = SAMPLE_CASES.find((x) => x.id === p.id);
      if (c.scenario === 'wrong-place') expect(p.after.render.tag, c.id).not.toBe(p.before.tag);
    }
    expect(neighbourTag('FLR-2-208')).toBe('FLR-2-212');
    expect(neighbourTag('AHU-2-CND')).toBe('AHU-6-CND');
  });

  it('placeholder plan covers every scenario and references known cases', () => {
    const scenarios = new Set(SAMPLE_CASES.map((c) => c.scenario));
    for (const s of ['pass', 'fail', 'wrong-place', 'reused', 'identical', 'uncertain', 'recurrence']) expect(scenarios.has(s), s).toBe(true);
    const ids = new Set(SAMPLE_CASES.map((c) => c.id));
    for (const c of SAMPLE_CASES) {
      if (c.meta.reuseAfterFrom) expect(ids.has(c.meta.reuseAfterFrom)).toBe(true);
      if (c.meta.recurrenceOf) expect(SAMPLE_CASES.find((x) => x.id === c.meta.recurrenceOf)?.kind).toBe('history');
    }
    const photos = planPhotos(SAMPLE_CASES);
    expect(photos.find((p) => p.id === 'history-08').after.copyOf).toEqual({ id: 'history-01', which: 'after' });
    expect(photos.find((p) => p.id === 'live-06').before.seed).toBe(photos.find((p) => p.id === 'history-04').before.seed);
    expect(buildManifest(SAMPLE_CASES).cases[0].kind).toBe('history');
  });
});

describe('import-photos-to-sample', () => {
  it('maps seed-demo cases to sample cases and rewrites references', () => {
    const raw = [
      { name: '_example', template: true, errors: [], meta: { summary: 't' } },
      { name: 'history/01', history: true, template: false, errors: [], meta: { summary: 'a', resolutionComment: 'r', expected: 'pass' }, before: 'b1', after: 'a1' },
      { name: 'history/02', history: true, template: false, errors: [], meta: { summary: 'b', resolutionComment: 'r', reuseAfterFrom: 'history/01/' }, before: 'b2', after: null },
      { name: 'Leak Again', history: false, template: false, errors: [], meta: { summary: 'c', recurrenceOf: 'history/01', notes: 'x' }, before: 'b3', after: 'a3' },
      { name: 'broken', history: false, template: false, errors: ['missing meta.json'], meta: {} },
    ];
    const out = toSampleCases(raw);
    expect(out.map((c) => c.id)).toEqual(['history-01', 'history-02', 'leak-again']);
    expect(out[1]).toMatchObject({ kind: 'history', scenario: 'reused', meta: { reuseAfterFrom: 'history-01', history: true } });
    expect(out[2]).toMatchObject({ kind: 'live', scenario: 'recurrence', meta: { recurrenceOf: 'history-01', history: false } });
    expect(out[2].meta.notes).toBeUndefined();
    expect(caseIdFor('history/07/')).toBe('history-07');
  });
});

describe('sample photo capture times (EXIF)', () => {
  const dir = path.resolve(__dirname, '..', 'static', 'audit', 'public', 'sample');
  const photo = (rel) => readFileSync(path.join(dir, '..', rel));
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

  it('bundled photos carry camera EXIF with an unset clock (never dated before the ticket)', async () => {
    const { readExif } = await import('../src/pipeline/exif.js');
    for (const c of manifest.cases.slice(0, 6)) {
      const meta = await readExif(photo(c.before));
      expect(meta, c.id).toMatchObject({ capturedAt: null, make: 'Ghostline' });
    }
  });

  it('stampCaptureTime dates the photo in place: same length, same pixels, readable capture time', async () => {
    const { readExif } = await import('../src/pipeline/exif.js');
    const { dhash } = await import('../src/pipeline/hash.js');
    const src = photo(manifest.cases[0].before);
    const at = Date.UTC(2027, 0, 5, 9, 30, 15);
    expect(plan.exifTime(at)).toBe('2027:01:05 09:30:15');
    const out = plan.stampCaptureTime(new Uint8Array(src), at);
    expect(out.length).toBe(src.length);
    expect(Buffer.from(src).equals(Buffer.from(plan.stampCaptureTime(new Uint8Array(src), at)))).toBe(false);
    const meta = await readExif(Buffer.from(out));
    expect(meta.capturedAt).toBe('2027-01-05T09:30:15.000Z');
    expect(meta.capturedAtZoned).toBe(false);
    expect(await dhash(Buffer.from(out))).toBe(await dhash(src));
    // Deterministic, and a no-op for bytes without an EXIF block.
    expect(Buffer.from(plan.stampCaptureTime(out, at)).equals(Buffer.from(out))).toBe(true);
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00]);
    expect(plan.stampCaptureTime(bare, at)).toBe(bare);
    expect(plan.stampCaptureTime(new Uint8Array([1, 2, 3]), at)).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('a sample load that stopped half way', () => {
  const createIssue = sd.SAMPLE_RESOLVERS.sampleCreateIssue;
  const payload = { projectKey: 'GHST', caseId: 'history-02', kind: 'history', meta: { summary: 'Loose handrail' } };
  const types = () => res(200, { values: [{ id: '6', name: 'Task' }] });

  it('a create Jira refused leaves no pending mark, so the next run creates at once instead of waiting', async () => {
    m.user.mockResolvedValueOnce(types()).mockResolvedValueOnce(res(500, { errorMessages: ['Internal server error'] }));
    const first = await createIssue({ payload, context: ctx });
    expect(first.error).toMatch(/Jira didn't create the sample work item \(Internal server error/);
    expect(m.kv.has('sample:GHST:history-02')).toBe(false);

    m.user.mockResolvedValueOnce(types()).mockResolvedValueOnce(res(201, { key: 'GHST-12', id: '1012' }));
    expect(await createIssue({ payload, context: ctx })).toMatchObject({ issueKey: 'GHST-12', created: true });
    expect(m.kv.get('sample:GHST:history-02')).toMatchObject({ issueKey: 'GHST-12', id: '1012' });
  });

  it('a create that threw (network) leaves no pending mark either', async () => {
    m.user.mockResolvedValueOnce(types()).mockRejectedValueOnce(new Error('socket hang up'));
    expect((await createIssue({ payload, context: ctx })).error).toMatch(/socket hang up/);
    expect(m.kv.has('sample:GHST:history-02')).toBe(false);
  });

  it('a mapped work item deleted since is forgotten and created again, never answered with the dead key', async () => {
    m.kv.set('sample:GHST:history-02', { issueKey: 'GHST-4', id: '1004', at: 1 });
    m.jira.getIssue.mockResolvedValue(null);
    m.user.mockResolvedValueOnce(types()).mockResolvedValueOnce(res(201, { key: 'GHST-13', id: '1013' }));
    expect(await createIssue({ payload, context: ctx })).toMatchObject({ issueKey: 'GHST-13', created: true });
    expect(m.kv.get('sample:GHST:history-02')).toMatchObject({ issueKey: 'GHST-13' });
  });

  it('a close that stopped after Done but before the exempt label came off finishes the job on the re-run', async () => {
    m.kv.set('sample:GHST:history-01', { issueKey: 'GHST-1', id: '1', at: 1 });
    m.jira.getIssue
      .mockResolvedValueOnce(sampleIssue({ labels: ['ghostline-sample', 'ghostline-sample-history-01', 'ghostline-exempt'], status: { statusCategory: { key: 'done' } } }))
      .mockResolvedValueOnce({ key: 'GHST-1', fields: { resolutiondate: '2026-12-01T10:00:00.000+0000' } });
    expect(await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } })).toEqual({ ok: true, alreadyDone: true });
    expect(m.jira.removeLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.app).not.toHaveBeenCalled();
    expect(m.indexClosed).toHaveBeenCalledWith({ issueKey: 'GHST-1' }, expect.any(Number));
  });

  it('a close whose app transition is refused tries as the user, and still takes the exempt label off', async () => {
    m.kv.set('sample:GHST:history-01', { issueKey: 'GHST-1', id: '1', at: 1 });
    m.jira.getIssue.mockResolvedValueOnce(sampleIssue()).mockResolvedValueOnce({ key: 'GHST-1', fields: { resolutiondate: '2026-12-01T10:00:00.000+0000' } });
    m.app.mockResolvedValueOnce(res(403, { errorMessages: ['Forbidden'] }));
    m.user.mockResolvedValueOnce(res(200, { transitions: [{ id: '31', to: { statusCategory: { key: 'done' } } }] })).mockResolvedValueOnce(res(204));
    expect(await sd.SAMPLE_RESOLVERS.sampleClose({ payload: { issueKey: 'GHST-1' } })).toEqual({ ok: true });
    expect(m.jira.addLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
    expect(m.jira.removeLabels).toHaveBeenCalledWith('GHST-1', ['ghostline-exempt']);
    expect(m.indexClosed).toHaveBeenCalled();
  });

  it('security: when the installer mapping can\'t be read, no sample step touches the work item', async () => {
    m.jira.getIssue.mockResolvedValue({ ...sampleIssue(), fields: { ...sampleIssue().fields, project: { key: 'GHST' } } });
    const get = vi.spyOn(m.kv, 'get').mockImplementation(() => {
      throw new Error('KVS unavailable');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const fn of ['sampleClose', 'sampleComment', 'sampleAttach']) {
        const r = await sd.SAMPLE_RESOLVERS[fn]({ payload: { issueKey: 'GHST-1', text: 'x', filename: 'after-x.jpg', base64: 'eA==', mimeType: 'image/jpeg' }, context: ctx });
        expect(r.error, fn).toMatch(/not a Ghostline sample/);
      }
    } finally {
      get.mockRestore();
      warn.mockRestore();
    }
    expect(m.jira.addLabels).not.toHaveBeenCalled();
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.user).not.toHaveBeenCalled();
    expect(m.app).not.toHaveBeenCalled();
  });
});
