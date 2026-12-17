import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  requestConfluence: vi.fn(),
  requestJira: vi.fn(),
  audit: {
    assertProjectAccess: vi.fn(async (k) => {
      if (!k) throw new Error('A project key is required.');
      return String(k).toUpperCase();
    }),
    buildAuditReport: vi.fn(),
  },
}));

vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce(
      (acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''),
      '',
    ),
  });
  const api = {
    asUser: () => ({ requestConfluence: m.requestConfluence, requestJira: m.requestJira }),
    asApp: () => ({ requestConfluence: m.requestConfluence, requestJira: m.requestJira }),
  };
  return { default: api, route, asUser: api.asUser, asApp: api.asApp };
});
vi.mock('../src/resolvers/audit.js', () => m.audit);

const report = await import('../src/confluence/report.js');
const publish = await import('../src/confluence/publish.js');
const { registerConfluence } = await import('../src/resolvers/confluence.js');
const { publishAuditReport } = await import('../src/rovo/publishReport.js');

const { buildReportStorage, buildReportTitle, esc, pct, assigneeRows, issueLink, siteRoot, lozenge } = report;

const RUN = {
  id: 'run-1',
  projectKey: 'FAC',
  days: 180,
  state: 'done',
  total: 40,
  eligible: 12,
  processed: 12,
  counts: { pass: 6, fail: 3, uncertain: 2, skipped: 1 },
  reusedPhotos: 2,
  recurrences: 1,
  startedAt: '2026-12-17T10:00:00.000Z',
  finishedAt: '2026-12-17T10:05:00.000Z',
};
const ITEMS = [
  { issueKey: 'FAC-1', summary: 'Oil leak under pump 3', assignee: 'Acme Pumps', verdict: 'fail', confidence: 91, reasons: ['Oil pool still visible under the pump'], flags: [] },
  { issueKey: 'FAC-2', summary: 'Cracked tile <lobby> & "entrance"', assignee: 'Bob', verdict: 'fail', confidence: 77, reasons: ['Crack visible'], flags: [{ code: 'after_reused_from_other_issue', hard: true }] },
  { issueKey: 'FAC-3', summary: 'Light out', assignee: 'Bob', verdict: 'pass', confidence: 95, reasons: [], flags: [] },
  { issueKey: 'FAC-4', summary: 'Door hinge', assignee: null, verdict: 'uncertain', confidence: 55, reasons: ['Angle differs'], flags: ['no_exif'] },
  { issueKey: 'FAC-9', summary: 'Oil leak again', assignee: 'Acme Pumps', verdict: 'fail', confidence: 60, reasons: '["still leaking"]', flags: '[]' },
];
const SUMMARY = {
  counts: { pass: 6, fail: 3, uncertain: 2, skipped: 1 },
  judged: 11,
  stillBrokenRate: 3 / 11,
  stillBrokenUpperBound: 5 / 11,
  byAssignee: [
    { name: 'Acme Pumps', total: 5, fail: 2, uncertain: 0, failRate: 0.4 },
    { name: 'Bob', total: 4, fail: 1, uncertain: 1, failRate: 0.25 },
    { name: 'Unassigned', total: 2, fail: 0, uncertain: 1, failRate: 0 },
  ],
  reusedClusters: [['FAC-2', 'FAC-7']],
  reusedPhotos: 2,
  recurrences: [{ issueKey: 'FAC-9', of: 'FAC-1' }],
  flagCounts: { after_reused_from_other_issue: 2, no_exif: 1 },
  worst: [],
};

const res = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

/** Well-formedness check: every tag opened is closed (ignores self-closing and void tags). */
function assertBalanced(xhtml) {
  const stack = [];
  for (const [, close, name, self] of xhtml.matchAll(/<(\/?)([a-zA-Z][\w:-]*)[^>]*?(\/?)>/g)) {
    if (self) continue;
    if (close) {
      expect(stack.pop()).toBe(name);
    } else stack.push(name);
  }
  expect(stack).toEqual([]);
}

describe('confluence/report (pure)', () => {
  it('escapes XML special characters and control chars', () => {
    expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    expect(esc('a\u0001b')).toBe('ab');
    expect(esc(null)).toBe('');
  });

  it('formats percentages and titles', () => {
    expect(pct(3 / 11)).toBe('27.3%');
    expect(pct(0.5)).toBe('50%');
    expect(pct(undefined)).toBe('0%');
    expect(buildReportTitle('FAC', new Date('2026-12-17T23:00:00Z'))).toBe('Ghostline Fix Quality Report — FAC — 2026-12-17');
  });

  it('normalizes site roots', () => {
    expect(siteRoot('https://acme.atlassian.net/wiki')).toBe('https://acme.atlassian.net');
    expect(siteRoot('https://acme.atlassian.net/')).toBe('https://acme.atlassian.net');
    expect(siteRoot('javascript:alert(1)')).toBe('');
    expect(siteRoot(undefined)).toBe('');
  });

  it('links issues plainly with a site, via the jira macro without one, and rejects junk keys', () => {
    expect(issueLink('FAC-1', 'https://acme.atlassian.net')).toBe('<a href="https://acme.atlassian.net/browse/FAC-1">FAC-1</a>');
    expect(issueLink('fac-1', '')).toContain('<ac:structured-macro ac:name="jira"');
    expect(issueLink('FAC-1', '')).toContain('<ac:parameter ac:name="key">FAC-1</ac:parameter>');
    expect(issueLink('<script>', 'https://x.atlassian.net')).toBe('&lt;script&gt;');
  });

  it('computes the real fix rate per assignee, worst first', () => {
    const rows = assigneeRows(SUMMARY.byAssignee);
    expect(rows.map((r) => r.name)).toEqual(['Bob', 'Unassigned', 'Acme Pumps']);
    expect(rows[0]).toMatchObject({ total: 4, pass: 2, fail: 1, uncertain: 1, realFixRate: 0.5 });
    expect(rows[2].realFixRate).toBeCloseTo(0.6);
  });

  it('derives assignee rows from items when the summary has none', () => {
    const rows = assigneeRows([], ITEMS);
    expect(rows.find((r) => r.name === 'Acme Pumps')).toMatchObject({ total: 2, fail: 2, pass: 0, realFixRate: 0 });
    expect(rows.find((r) => r.name === 'Unassigned')).toMatchObject({ total: 1, uncertain: 1 });
  });

  it('builds a complete, well-formed storage body', () => {
    const xhtml = buildReportStorage(RUN, ITEMS, SUMMARY, {
      site: 'https://acme.atlassian.net/wiki',
      projectName: 'Facilities',
      generatedAt: '2026-12-17T12:00:00Z',
    });
    assertBalanced(xhtml);
    // headline: warning panel because 27% >= 10%
    expect(xhtml).toMatch(/^<ac:structured-macro ac:name="warning"/);
    expect(xhtml).toContain('27.3% of Done tickets still show the problem');
    expect(xhtml).toContain('Up to <strong>45.5%</strong>');
    // stats + lozenges
    expect(xhtml).toContain('<h2>At a glance</h2>');
    expect(xhtml).toContain(lozenge('fail'));
    // assignee table
    expect(xhtml).toContain('Real fix rate by assignee / contractor');
    expect(xhtml).toContain('<strong>50%</strong>');
    // still-broken list with links, highest confidence first, escaped summaries, flags
    expect(xhtml).toContain('<h2>Still broken (3)</h2>');
    expect(xhtml.indexOf('browse/FAC-1')).toBeLessThan(xhtml.indexOf('browse/FAC-2'));
    expect(xhtml).toContain('Cracked tile &lt;lobby&gt; &amp; &quot;entrance&quot;');
    expect(xhtml).toContain('Photo reused from another ticket');
    expect(xhtml).toContain('still leaking'); // JSON-string reasons parsed
    // uncertain, clusters, recurrences, flags, methodology, footer
    expect(xhtml).toContain('Waiting for human review (1)');
    expect(xhtml).toContain('Reused photo clusters (1)');
    expect(xhtml).toContain('<a href="https://acme.atlassian.net/browse/FAC-7">FAC-7</a>');
    expect(xhtml).toContain('Problems that came back (1)');
    expect(xhtml).toContain('Forensic findings');
    expect(xhtml).toContain('Localize → crop → compare');
    expect(xhtml).toContain('Human review calibration');
    expect(xhtml).toContain('Facilities (FAC)');
    expect(xhtml).toContain('audit run run-1');
    expect(xhtml).not.toMatch(/<script/i);
  });

  it('uses an info panel for a low rate and flags partial results', () => {
    const xhtml = buildReportStorage(
      { ...RUN, state: 'running' },
      [{ issueKey: 'FAC-3', verdict: 'pass' }],
      { counts: { pass: 19, fail: 1, uncertain: 0, skipped: 0 }, judged: 20, stillBrokenRate: 0.05, stillBrokenUpperBound: 0.05 },
    );
    assertBalanced(xhtml);
    expect(xhtml).toMatch(/^<ac:structured-macro ac:name="info"/);
    expect(xhtml).toContain('Partial results');
    expect(xhtml).toContain('No audited Done work item still shows the problem.');
    expect(xhtml).not.toContain('Waiting for human review');
  });

  it('degrades gracefully for an empty run, a missing summary and no run at all', () => {
    const empty = buildReportStorage({ ...RUN, counts: undefined }, [], undefined);
    assertBalanced(empty);
    expect(empty).toContain('No audited work items yet');
    const none = buildReportStorage(null, null, null, { projectKey: 'FAC' });
    assertBalanced(none);
    expect(none).toContain('has not audited FAC yet');
  });

  it('caps the still-broken table', () => {
    const many = Array.from({ length: report.MAX_BROKEN_ROWS + 7 }, (_, i) => ({ issueKey: `FAC-${i + 1}`, verdict: 'fail', confidence: 80 }));
    const xhtml = buildReportStorage(RUN, many, { counts: { pass: 0, fail: many.length, uncertain: 0, skipped: 0 } });
    expect(xhtml).toContain('…and 7 more');
    expect(xhtml.match(/ac:name="jira"/g)).toHaveLength(report.MAX_BROKEN_ROWS);
  });
});

describe('confluence/publish', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.audit.buildAuditReport.mockResolvedValue({ run: RUN, items: ITEMS, summary: SUMMARY });
    m.requestJira.mockResolvedValue(res({ key: 'FAC', name: 'Facilities' }));
  });

  const spacesBody = {
    results: [
      { id: '11', key: '~me', name: 'My space', type: 'personal' },
      { id: '22', key: 'OPS', name: 'Operations', type: 'global' },
      { id: '33', key: 'RO', name: 'Archive', type: 'global' },
    ],
    _links: { base: 'https://acme.atlassian.net/wiki' },
  };
  const opsFor = (url) => {
    if (url.includes('/spaces/33/')) return res({ operations: [{ operation: 'read', targetType: 'space' }] });
    return res({ operations: [{ operation: 'read', targetType: 'space' }, { operation: 'create', targetType: 'page' }] });
  };

  it('lists spaces, global before personal, with create-page permission', async () => {
    m.requestConfluence.mockImplementation(async (r) => (r.value.includes('/operations') ? opsFor(r.value) : res(spacesBody)));
    const { spaces, base } = await publish.listSpaces();
    expect(base).toBe('https://acme.atlassian.net/wiki');
    expect(spaces.map((s) => s.key)).toEqual(['RO', 'OPS', '~me']);
    expect(spaces.map((s) => s.canCreatePage)).toEqual([false, true, true]);
  });

  it('creates a new page in the first writable space when none is given', async () => {
    m.requestConfluence.mockImplementation(async (r, init) => {
      if (r.value.startsWith('/wiki/api/v2/spaces?')) return res(spacesBody);
      if (r.value.includes('/operations')) return opsFor(r.value);
      if (r.value.startsWith('/wiki/api/v2/pages?')) return res({ results: [] });
      if (r.value === '/wiki/api/v2/pages' && init.method === 'POST') {
        return res({ id: '999', version: { number: 1 }, _links: { webui: '/spaces/OPS/pages/999/Report', base: 'https://acme.atlassian.net/wiki' } });
      }
      throw new Error(`unexpected ${r.value}`);
    });
    const out = await publish.publishReport({ projectKey: 'fac', now: new Date('2026-12-17T12:00:00Z') });
    expect(out).toMatchObject({
      url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/999/Report',
      pageId: '999',
      title: 'Ghostline Fix Quality Report — FAC — 2026-12-17',
      spaceKey: 'OPS',
      created: true,
      version: 1,
    });
    const post = m.requestConfluence.mock.calls.find(([, init]) => init?.method === 'POST');
    const body = JSON.parse(post[1].body);
    expect(body).toMatchObject({ spaceId: '22', status: 'current', title: out.title, body: { representation: 'storage' } });
    expect(body.body.value).toContain('https://acme.atlassian.net/browse/FAC-1');
    expect(post[1].headers['Content-Type']).toBe('application/json');
    const search = m.requestConfluence.mock.calls.find(([r]) => r.value.startsWith('/wiki/api/v2/pages?'))[0].value;
    expect(search).toContain('space-id=22');
    expect(search).toContain('title=Ghostline+Fix+Quality+Report');
  });

  it('updates the existing page for today with version + 1 in the given space', async () => {
    m.requestConfluence.mockImplementation(async (r, init) => {
      if (r.value.startsWith('/wiki/api/v2/spaces?keys=OPS')) return res({ results: [spacesBody.results[1]], _links: spacesBody._links });
      if (r.value.includes('/operations')) return opsFor(r.value);
      if (r.value.startsWith('/wiki/api/v2/pages?')) {
        return res({ results: [{ id: '555', title: 'Ghostline Fix Quality Report — FAC — 2026-12-17', version: { number: 4 } }] });
      }
      if (r.value === '/wiki/api/v2/pages/555' && init.method === 'PUT') return res({ id: '555', version: { number: 5 }, _links: { webui: '/spaces/OPS/pages/555' } });
      throw new Error(`unexpected ${r.value}`);
    });
    const out = await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS', now: new Date('2026-12-17T08:00:00Z') });
    expect(out).toMatchObject({ created: false, version: 5, pageId: '555', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/555' });
    const put = m.requestConfluence.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(put[1].body)).toMatchObject({ id: '555', status: 'current', version: { number: 5 } });
  });

  it('refuses spaces the user cannot write to, invalid input, and projects with no audit', async () => {
    m.requestConfluence.mockImplementation(async (r) => {
      if (r.value.startsWith('/wiki/api/v2/spaces?keys=RO')) return res({ results: [spacesBody.results[2]] });
      if (r.value.includes('/operations')) return opsFor(r.value);
      return res({ results: [] });
    });
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'RO' })).rejects.toThrow(/permission to create pages/);
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'bad key!' })).rejects.toThrow(/valid Confluence space key/);
    await expect(publish.publishReport({ projectKey: 'FAC', parentId: 'abc' })).rejects.toThrow(/numeric/);
    m.audit.buildAuditReport.mockResolvedValueOnce({ run: null, items: [], summary: {} });
    await expect(publish.publishReport({ projectKey: 'FAC' })).rejects.toThrow(/No audit has been run/);
    expect(m.requestConfluence.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('explains Confluence auth failures and thrown requests without leaking bodies', async () => {
    m.requestConfluence.mockResolvedValue(res({ message: 'secret detail' }, 401));
    await expect(publish.listSpaces()).rejects.toThrow(/connected to Confluence/);
    m.requestConfluence.mockRejectedValue(new Error('permission-scope-required'));
    await expect(publish.listSpaces()).rejects.toThrow(/could not reach Confluence/);
    expect(publish.explainStatus(404, 'x')).toMatch(/not found/);
    expect(publish.explainStatus(500, 'x')).toMatch(/HTTP 500/);
  });

  it('builds page URLs from absolute and relative webui links', () => {
    expect(publish.pageUrl({ _links: { webui: 'https://a.net/x' } }, '')).toBe('https://a.net/x');
    expect(publish.pageUrl({ id: '7', _links: {} }, 'https://a.net/wiki')).toBe('https://a.net/wiki/pages/viewpage.action?pageId=7');
    expect(publish.pageUrl({}, '')).toBeNull();
  });
});

describe('resolver + rovo surfaces', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.audit.buildAuditReport.mockResolvedValue({ run: RUN, items: ITEMS, summary: SUMMARY });
    m.requestJira.mockResolvedValue(res({ name: 'Facilities' }));
  });

  it('registers listConfluenceSpaces and publishReport, returning {error} instead of throwing', async () => {
    const defs = {};
    registerConfluence({ define: (name, fn) => (defs[name] = fn) });
    expect(Object.keys(defs)).toEqual(['listConfluenceSpaces', 'publishReport']);

    m.requestConfluence.mockImplementation(async (r) =>
      r.value.includes('/operations')
        ? res({ operations: r.value.includes('/33/') ? [] : [{ operation: 'create', targetType: 'page' }] })
        : res({ results: [{ id: '33', key: 'RO', name: 'Archive', type: 'global' }, { id: '22', key: 'OPS', name: 'Operations', type: 'global' }] }),
    );
    const list = await defs.listConfluenceSpaces({ payload: {} });
    expect(list.spaces.map((s) => s.key)).toEqual(['OPS']);
    expect(list.defaultSpaceKey).toBe('OPS');

    m.requestConfluence.mockResolvedValue(res({}, 403));
    const err = await defs.publishReport({ payload: { projectKey: 'FAC' } });
    expect(err.error).toMatch(/HTTP 403/);
  });

  it('publish-audit-report action returns a compact result', async () => {
    m.requestConfluence.mockImplementation(async (r, init) => {
      if (r.value.startsWith('/wiki/api/v2/spaces?')) return res({ results: [{ id: '22', key: 'OPS', name: 'Operations', type: 'global' }], _links: { base: 'https://acme.atlassian.net/wiki' } });
      if (r.value.includes('/operations')) return res({ operations: [{ operation: 'create', targetType: 'page' }] });
      if (r.value.startsWith('/wiki/api/v2/pages?')) return res({ results: [] });
      if (init?.method === 'POST') return res({ id: '1', version: { number: 1 }, _links: { webui: '/spaces/OPS/pages/1' } });
      throw new Error('unexpected');
    });
    const out = await publishAuditReport({ projectKey: 'fac', spaceKey: 'OPS' });
    expect(out).toMatchObject({ projectKey: 'FAC', action: 'created', spaceKey: 'OPS', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/1' });
    expect(out.message).toContain('Published');
    await expect(publishAuditReport({})).rejects.toThrow(/project key/);
  });
});

describe('manifest wiring for publish-audit-report', () => {
  it('declares the action and exposes it to the agent, skill and MCP server, with Confluence scopes', async () => {
    const { readFileSync } = await import('node:fs');
    const yaml = (await import('js-yaml')).default;
    const mf = yaml.load(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
    const action = mf.modules.action.find((a) => a.key === 'publish-audit-report');
    expect(action).toMatchObject({ function: 'rovo-actions', actionVerb: 'CREATE' });
    expect(action.inputs.projectKey.required).toBe(true);
    expect(action.inputs.spaceKey.required).toBe(false);
    expect(mf.modules['rovo:agent'][0].actions).toContain('publish-audit-report');
    expect(mf.modules['rovo:mcp'][0].tools).toContain('publish-audit-report');
    expect(mf.modules['rovo:skill'][0].dependencies.tools).toContain('publish-audit-report');
    expect(mf.permissions.scopes).toEqual(expect.arrayContaining(['read:space:confluence', 'read:page:confluence', 'write:page:confluence']));
    const actionsSrc = readFileSync(new URL('../src/rovo/actions.js', import.meta.url), 'utf8');
    expect(actionsSrc).toMatch(/'publish-audit-report': publishAuditReport/);
  });
});
