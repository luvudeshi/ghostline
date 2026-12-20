import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md

const m = vi.hoisted(() => ({
  kv: new Map(),
  kvFail: { get: false, set: false },
  requestJira: vi.fn(),
}));

vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k) => {
      if (m.kvFail.get) throw new Error('KVS unavailable');
      return m.kv.get(k);
    },
    set: async (k, v) => {
      if (m.kvFail.set) throw new Error('KVS unavailable');
      m.kv.set(k, JSON.parse(JSON.stringify(v)));
    },
    delete: async (k) => void m.kv.delete(k),
    query: () => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) }),
  };
  return { kvs, default: kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } };
});
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route, fetch: vi.fn() };
});

const {
  gateOn,
  resetGateMemo,
  gateCacheKey,
  schemeWorkflows,
  bulkWorkflows,
  decideGate,
  workflowsWithGate,
  GATE_CACHE_MS,
  GATE_UNKNOWN_CACHE_MS,
} = await import('../src/pipeline/gateStatus.js');
const { SETTINGS_KEY, _resetSettingsMemo } = await import('../src/settings.js');

const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const rule = (name, { draft = false, disabled = false, transition = 'Mark as done' } = {}) => ({
  workflowId: { name, draft },
  validators: [{ id: `r-${name}`, key: 'ghostline-done-gate', configuration: { value: '', disabled }, transition: { id: 31, name: transition } }],
});

/**
 * A small Jira: which workflows carry the rule, and which workflows each project uses.
 * projects: { KEY: { id, types: [issueTypeId], scheme?: { defaultWorkflow, issueTypeMappings }, teamManaged?: [{ name, types }] } }
 */
function jira({ rules = [], projects = {}, fail = {} } = {}) {
  const calls = [];
  m.requestJira.mockImplementation(async (r, opts = {}) => {
    const url = r.value;
    calls.push(`${opts.method || 'GET'} ${url.split('?')[0]}`);
    if (url.startsWith('/rest/api/3/workflow/rule/config')) {
      if (fail.rules) return json({}, fail.rules);
      return json({ isLast: true, values: rules });
    }
    if (url.startsWith('/rest/api/3/project/')) {
      const key = decodeURIComponent(url.split('/').pop());
      const p = projects[key];
      if (!p || fail.project) return json({}, fail.project || 404);
      return json({ id: p.id, key, issueTypes: (p.types || []).map((id) => ({ id })) });
    }
    if (url.startsWith('/rest/api/3/workflowscheme/project')) {
      if (fail.scheme) return json({}, fail.scheme);
      const id = new URLSearchParams(url.split('?')[1]).get('projectId');
      const p = Object.values(projects).find((x) => x.id === id);
      // Jira leaves team-managed projects out of this response.
      return json({ values: p?.scheme ? [{ projectIds: [id], workflowScheme: { id: 1, name: 'Scheme', ...p.scheme } }] : [] });
    }
    if (url.startsWith('/rest/api/3/workflows') && opts.method === 'POST') {
      if (fail.bulk) return json({}, fail.bulk);
      const asked = JSON.parse(opts.body).projectAndIssueTypes;
      const p = Object.values(projects).find((x) => x.id === asked[0]?.projectId);
      return json({
        workflows: (p?.teamManaged || []).map((w) => ({
          id: `wf-${w.name}`,
          name: w.name,
          ...(w.types ? { usages: [{ project: { id: p.id }, issueTypes: w.types }] } : {}),
        })),
      });
    }
    return json({}, 404);
  });
  return calls;
}

const T0 = Date.parse('2026-12-18T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  m.kv.clear();
  m.kvFail.get = false;
  m.kvFail.set = false;
  resetGateMemo();
  _resetSettingsMemo();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('gateOn', () => {
  it('is on when the project scheme uses a published workflow that carries the validator', async () => {
    jira({
      rules: [rule('Facilities workflow')],
      projects: { FAC: { id: '10000', types: ['1', '2'], scheme: { defaultWorkflow: 'Facilities workflow', issueTypeMappings: {} } } },
    });
    expect(await gateOn('FAC', { now: T0 })).toBe(true);
  });

  it('is off for every project, without reading any project, when no workflow carries the validator', async () => {
    const calls = jira({ rules: [], projects: { FAC: { id: '10000', types: ['1'], scheme: { defaultWorkflow: 'jira' } } } });
    expect(await gateOn('FAC', { now: T0 })).toBe(false);
    expect(await gateOn('GHST', { now: T0 })).toBe(false);
    expect(calls.every((c) => c === 'GET /rest/api/3/workflow/rule/config')).toBe(true);
  });

  it('is off when the validator is on a workflow this project does not use', async () => {
    jira({
      rules: [rule('Facilities workflow')],
      projects: { GHST: { id: '10007', types: ['1'], scheme: { defaultWorkflow: 'Software Simplified Workflow for Project GHST' } } },
    });
    expect(await gateOn('GHST', { now: T0 })).toBe(false);
  });

  it('does not count a draft workflow or a rule that is switched off', async () => {
    jira({
      rules: [rule('Facilities workflow', { draft: true }), rule('Fleet workflow', { disabled: true })],
      projects: {
        FAC: { id: '10000', types: ['1'], scheme: { defaultWorkflow: 'Facilities workflow' } },
        FLT: { id: '10001', types: ['1'], scheme: { defaultWorkflow: 'Fleet workflow' } },
      },
    });
    expect(await gateOn('FAC', { now: T0 })).toBe(false);
    expect(await gateOn('FLT', { now: T0 })).toBe(false);
  });

  it('a workflow shared by two projects turns the gate on for both, and not for a third', async () => {
    jira({
      rules: [rule('Facilities workflow')],
      projects: {
        FAC: { id: '10000', types: ['1'], scheme: { defaultWorkflow: 'Facilities workflow' } },
        OPS: { id: '10001', types: ['1'], scheme: { defaultWorkflow: 'jira', issueTypeMappings: { 1: 'Facilities workflow' } } },
        HR: { id: '10002', types: ['1'], scheme: { defaultWorkflow: 'jira' } },
      },
    });
    expect(await gateOn('FAC', { now: T0 })).toBe(true);
    expect(await gateOn('OPS', { now: T0 })).toBe(true);
    expect(await gateOn('HR', { now: T0 })).toBe(false);
  });

  it('answers per issue type when the scheme maps issue types to different workflows', async () => {
    jira({
      rules: [rule('Repair workflow')],
      projects: {
        FAC: { id: '10000', types: ['10', '11', '12'], scheme: { defaultWorkflow: 'jira', issueTypeMappings: { 10: 'Repair workflow', 11: 'Inspection workflow' } } },
      },
    });
    expect(await gateOn('FAC', { issueTypeId: '10', now: T0 })).toBe(true);
    expect(await gateOn('FAC', { issueTypeId: 11, now: T0 })).toBe(false);
    // 12 is not mapped: the default workflow ('jira') serves it.
    expect(await gateOn('FAC', { issueTypeId: '12', now: T0 })).toBe(false);
    // The project as a whole, and an issue type the scheme lookup never saw.
    expect(await gateOn('FAC', { now: T0 })).toBe(true);
    expect(await gateOn('FAC', { issueTypeId: '99', now: T0 })).toBe(true);
  });

  it('ignores the default workflow when every issue type of the project is mapped elsewhere', async () => {
    jira({
      rules: [rule('jira')],
      projects: { FAC: { id: '10000', types: ['10'], scheme: { defaultWorkflow: 'jira', issueTypeMappings: { 10: 'Repair workflow' } } } },
    });
    expect(await gateOn('FAC', { now: T0 })).toBe(false);
  });

  it('team-managed: reads the project workflows in bulk when the scheme lookup leaves the project out', async () => {
    const calls = jira({
      rules: [rule('Task workflow for TMG')],
      projects: {
        TMG: { id: '10010', types: ['20', '21'], teamManaged: [{ name: 'Task workflow for TMG', types: ['20'] }, { name: 'Bug workflow for TMG', types: ['21'] }] },
        TM2: { id: '10011', types: ['30'], teamManaged: [{ name: 'Task workflow for TM2' }] },
      },
    });
    expect(await gateOn('TMG', { now: T0 })).toBe(true);
    expect(await gateOn('TMG', { issueTypeId: '20', now: T0 })).toBe(true);
    expect(await gateOn('TMG', { issueTypeId: '21', now: T0 })).toBe(false);
    expect(await gateOn('TM2', { now: T0 })).toBe(false);
    expect(calls).toContain('POST /rest/api/3/workflows');
  });

  it('is unknown (null), never an error, when Jira cannot be read', async () => {
    const project = { FAC: { id: '10000', types: ['1'], scheme: { defaultWorkflow: 'Facilities workflow' } } };
    jira({ rules: [rule('Facilities workflow')], projects: project, fail: { rules: 500 } });
    expect(await gateOn('FAC', { now: T0 })).toBeNull();

    resetGateMemo();
    m.kv.clear();
    jira({ rules: [rule('Facilities workflow')], projects: project, fail: { project: 403 } });
    expect(await gateOn('FAC', { now: T0 })).toBeNull();

    resetGateMemo();
    m.kv.clear();
    jira({ rules: [rule('Facilities workflow')], projects: { TMG: { id: '10010', types: ['20'] } }, fail: { scheme: 403, bulk: 400 } });
    expect(await gateOn('TMG', { now: T0 })).toBeNull();

    resetGateMemo();
    m.kv.clear();
    m.requestJira.mockRejectedValue(new Error('socket hang up'));
    expect(await gateOn('FAC', { now: T0 })).toBeNull();
  });

  it('is unknown rather than off when the rule sits on a workflow Jira did not name', async () => {
    jira({
      rules: [{ workflowId: { draft: false }, validators: [{ id: 'r', configuration: {}, transition: { name: 'Done' } }] }],
      projects: { FAC: { id: '10000', types: ['1'], scheme: { defaultWorkflow: 'jira' } } },
    });
    expect(await gateOn('FAC', { now: T0 })).toBeNull();
  });

  it('answers null for something that is not a project key, without calling Jira', async () => {
    jira();
    for (const bad of [null, undefined, '', 'fac 1', '../x', 12]) expect(await gateOn(bad, { now: T0 })).toBeNull();
    expect(m.requestJira).not.toHaveBeenCalled();
  });

  it('accepts a lower-case key', async () => {
    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    expect(await gateOn('fac', { now: T0 })).toBe(true);
  });

  it('caches a known answer in KVS for 5 minutes', async () => {
    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    expect(await gateOn('FAC', { now: T0 })).toBe(true);
    expect(m.kv.get(gateCacheKey('FAC'))).toMatchObject({ any: true, at: new Date(T0).toISOString() });
    expect(m.requestJira).toHaveBeenCalled();

    // The rule is removed in Jira; a cold function instance still answers from KVS inside the window.
    jira({ rules: [], projects: {} });
    m.requestJira.mockClear();
    resetGateMemo();
    expect(await gateOn('FAC', { now: T0 + GATE_CACHE_MS - 1000 })).toBe(true);
    expect(m.requestJira).not.toHaveBeenCalled();

    resetGateMemo();
    expect(await gateOn('FAC', { now: T0 + GATE_CACHE_MS + 1000 })).toBe(false);
    expect(m.requestJira).toHaveBeenCalled();
  });

  it('calls during a running lookup share it; once it settles, KVS is the only cache', async () => {
    const projects = { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } };
    jira({ rules: [], projects });
    const [a, b] = await Promise.all([gateOn('FAC', { now: T0 }), gateOn('FAC', { issueTypeId: '1', now: T0 })]);
    expect([a, b]).toEqual([false, false]);
    const n = m.requestJira.mock.calls.length;
    // A warm instance answers from KVS without asking Jira again...
    expect(await gateOn('FAC', { now: T0 + 30 * 1000 })).toBe(false);
    expect(m.requestJira.mock.calls.length).toBe(n);
    // ...and Get started turning the gate on (it deletes gate:FAC) is seen at once, not a minute later.
    jira({ rules: [rule('W')], projects });
    m.kv.delete(gateCacheKey('FAC'));
    expect(await gateOn('FAC', { now: T0 + 31 * 1000 })).toBe(true);
  });

  it('fresh: true asks Jira again at once and replaces the cached answer (right after a workflow change)', async () => {
    const projects = { GHST: { id: '7', types: ['1'], scheme: { defaultWorkflow: 'GHST workflow' } } };
    jira({ rules: [rule('Facilities workflow')], projects });
    expect(await gateOn('GHST', { now: T0 })).toBe(false);

    // An admin adds the validator to the project's workflow a few seconds later.
    jira({ rules: [rule('Facilities workflow'), rule('GHST workflow')], projects });
    expect(await gateOn('GHST', { now: T0 + 5000 })).toBe(false);
    expect(await gateOn('GHST', { fresh: true, now: T0 + 5000 })).toBe(true);
    expect(m.kv.get(gateCacheKey('GHST'))).toMatchObject({ any: true });
    // Later plain calls see the new answer, warm or cold.
    expect(await gateOn('GHST', { now: T0 + 6000 })).toBe(true);
    resetGateMemo();
    m.requestJira.mockClear();
    expect(await gateOn('GHST', { now: T0 + 7000 })).toBe(true);
    expect(m.requestJira).not.toHaveBeenCalled();
  });

  it('retries an unknown answer after 1 minute, not 5', async () => {
    jira({ rules: [rule('W')], projects: {}, fail: { rules: 503 } });
    expect(await gateOn('FAC', { now: T0 })).toBeNull();
    expect(m.kv.get(gateCacheKey('FAC'))).toMatchObject({ any: null });

    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    resetGateMemo();
    expect(await gateOn('FAC', { now: T0 + GATE_UNKNOWN_CACHE_MS - 1000 })).toBeNull();
    resetGateMemo();
    expect(await gateOn('FAC', { now: T0 + GATE_UNKNOWN_CACHE_MS + 1000 })).toBe(true);
  });

  it('still answers when KVS is down (no cache, same result)', async () => {
    m.kvFail.get = true;
    m.kvFail.set = true;
    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    expect(await gateOn('FAC', { now: T0 })).toBe(true);
  });

  it('is off, without asking Jira, for a project the admin setting does not enforce', async () => {
    m.kv.set(SETTINGS_KEY, { enforcement: { allProjects: false, projects: ['OPS'] } });
    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    expect(await gateOn('FAC', { now: T0 })).toBe(false);
    expect(m.requestJira).not.toHaveBeenCalled();
    // The enforced project still follows its workflow.
    expect(await gateOn('OPS', { now: T0 })).toBeNull();
    expect(m.requestJira).toHaveBeenCalled();
  });

  it('gives up with null when the lookup is slower than the timeout, then answers from the finished lookup', async () => {
    jira({ rules: [rule('W')], projects: { FAC: { id: '1', types: ['1'], scheme: { defaultWorkflow: 'W' } } } });
    const answer = m.requestJira.getMockImplementation();
    m.requestJira.mockImplementation(async (...a) => {
      await new Promise((r) => setTimeout(r, 30));
      return answer(...a);
    });
    expect(await gateOn('FAC', { now: T0, timeoutMs: 5 })).toBeNull();
    await new Promise((r) => setTimeout(r, scaled(200))); // the lookup finishes in the background
    expect(await gateOn('FAC', { now: T0 + 1000, timeoutMs: 5 })).toBe(true);
  });
});

describe('workflowsWithGate', () => {
  it('follows pages and returns the published workflow names', async () => {
    let page = 0;
    m.requestJira.mockImplementation(async () => {
      page += 1;
      return page === 1 ? json({ isLast: false, values: [rule('A'), rule('B', { draft: true })] }) : json({ isLast: true, values: [rule('C')] });
    });
    const out = await workflowsWithGate();
    expect([...out.names].sort()).toEqual(['A', 'C']);
    expect(out.unnamed).toBe(false);
    expect(page).toBe(2);
  });
});

describe('gate helpers (pure)', () => {
  it('schemeWorkflows picks the scheme of the asked project', () => {
    const body = {
      values: [
        { projectIds: ['2'], workflowScheme: { defaultWorkflow: 'other' } },
        { projectIds: ['1'], workflowScheme: { defaultWorkflow: 'jira', issueTypeMappings: { 10: 'Repair' } } },
      ],
    };
    expect(schemeWorkflows(body, 1)).toEqual({ fallback: 'jira', byType: { 10: 'Repair' } });
    expect(schemeWorkflows({ values: [] }, 1)).toBeNull();
    expect(schemeWorkflows(null, 1)).toBeNull();
    expect(schemeWorkflows({ values: [{ projectIds: ['1'], workflowScheme: {} }] }, 1)).toBeNull();
  });

  it('bulkWorkflows reads names, and issue types from usages of this project only', () => {
    const body = {
      workflows: [
        { name: 'Task wf', usages: [{ project: { id: '1' }, issueTypes: ['20'] }, { project: { id: '9' }, issueTypes: ['99'] }] },
        { name: 'Bug wf', usages: [{ projectId: '1', issueTypeIds: [{ id: '21' }] }] },
        { name: '' },
      ],
    };
    expect(bulkWorkflows(body, '1')).toEqual({ fallback: null, byType: { 20: 'Task wf', 21: 'Bug wf' }, names: ['Task wf', 'Bug wf'] });
    expect(bulkWorkflows({ workflows: [] }, '1')).toBeNull();
    expect(bulkWorkflows(undefined, '1')).toBeNull();
  });

  it('decideGate is unknown without the project workflows', () => {
    expect(decideGate(null, new Set(['A']))).toEqual({ any: null, byType: {} });
    expect(decideGate({ fallback: 'A', byType: {} }, new Set(['A']), [])).toEqual({ any: true, byType: {} });
    expect(decideGate({ fallback: 'A', byType: { 1: 'B' } }, new Set(['B']), ['1', '2'])).toEqual({ any: true, byType: { 1: true, 2: false } });
  });
});
