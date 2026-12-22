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

// The REAL route (it is pure): path params are inserted raw and '/', '..', '?' or '#' throw, exactly
// as in production. Only the network calls are mocked.
vi.mock('@forge/api', async () => {
  const { route } = await vi.importActual('@forge/api');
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
    expect(buildReportTitle('FAC', new Date('2026-12-17T23:00:00Z'))).toBe('Ghostline fix quality report: FAC, 2026-12-17');
    // 7pm and 9pm US Eastern on Dec 17 are Dec 18 in UTC: the publisher's day wins when a zone is given.
    expect(buildReportTitle('FAC', new Date('2026-12-18T00:00:00Z'), 'America/New_York')).toBe('Ghostline fix quality report: FAC, 2026-12-17');
    expect(buildReportTitle('FAC', new Date('2026-12-18T02:00:00Z'), 'America/New_York')).toBe('Ghostline fix quality report: FAC, 2026-12-17');
    expect(buildReportTitle('FAC', new Date('2026-12-18T02:00:00Z'), 'Not/AZone')).toBe('Ghostline fix quality report: FAC, 2026-12-18');
    // Sentence case, the audit page's name for it, and no em dashes.
    expect(buildReportTitle('FAC')).toMatch(/^Ghostline fix quality report: FAC, \d{4}-\d{2}-\d{2}$/);
    expect(buildReportTitle('FAC')).not.toMatch(/[—–]/);
    expect(report.isoMinute('2026-12-18T02:05:00Z', 'America/New_York')).toBe('2026-12-17 21:05 EST');
    expect(report.isoMinute('2026-12-18T02:05:00Z')).toBe('2026-12-18 02:05 UTC');
  });

  it('normalizes site roots', () => {
    expect(siteRoot('https://acme.atlassian.net/wiki')).toBe('https://acme.atlassian.net');
    expect(siteRoot('https://acme.atlassian.net/')).toBe('https://acme.atlassian.net');
    expect(siteRoot('javascript:alert(1)')).toBe('');
    expect(siteRoot(undefined)).toBe('');
  });

  it('links issues plainly with a site, prints the plain key without one, and rejects junk keys', () => {
    expect(issueLink('FAC-1', 'https://acme.atlassian.net')).toBe('<a href="https://acme.atlassian.net/browse/FAC-1">FAC-1</a>');
    // No serverless Jira macro: on Cloud it renders "Unable to locate Jira server".
    expect(issueLink('fac-1', '')).toBe('FAC-1');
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
    expect(xhtml).toContain('<ac:parameter ac:name="title">27.3% of Done work items still show the problem</ac:parameter>');
    expect(xhtml).toContain('Up to <strong>45.5%</strong>');
    // stats + lozenges
    expect(xhtml).toContain('<h2>At a glance</h2>');
    expect(xhtml).toContain(lozenge('fail'));
    // assignee table
    expect(xhtml).toContain('<h2>Real fix rate by assignee</h2>');
    expect(xhtml).toContain('<strong>50%</strong>');
    // still-broken list with links, highest confidence first, escaped summaries, flags
    expect(xhtml).toContain('<h2>Not fixed (3)</h2>');
    // #374 the status is named as the apps name it, in the lozenge, the tables, the heading and the method note
    expect(lozenge('fail')).toContain('<ac:parameter ac:name="title">Not fixed</ac:parameter>');
    expect(xhtml).toContain('<th><p><strong>Not fixed</strong></p></th>');
    expect(xhtml).toContain('Not-fixed rate = not fixed ÷ audited (verified + not fixed + needs review).');
    expect(xhtml).not.toMatch(/still.broken/i);
    expect(xhtml.indexOf('browse/FAC-1')).toBeLessThan(xhtml.indexOf('browse/FAC-2'));
    expect(xhtml).toContain('Cracked tile &lt;lobby&gt; &amp; &quot;entrance&quot;');
    expect(xhtml).toContain('<em>Reused photo</em>');
    expect(xhtml).toContain('still leaking'); // JSON-string reasons parsed
    // uncertain, clusters, recurrences, flags, methodology, footer
    expect(xhtml).toContain('<h2>Waiting for review (1)</h2>');
    expect(xhtml).toContain('<h2>Reused photos (1)</h2>');
    expect(xhtml).toContain('<a href="https://acme.atlassian.net/browse/FAC-7">FAC-7</a>');
    expect(xhtml).toContain('Problems that came back (1)');
    expect(xhtml).toContain('<h2>Photo check findings</h2>');
    expect(xhtml).toContain('<strong>Fixed?</strong> Ghostline first finds the reported problem in the before photo');
    expect(xhtml).toContain('<strong>Review and calibration.</strong>');
    expect(xhtml).not.toMatch(/\bAI\b|forensic|\bticket|→| · /i);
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
    expect(xhtml).not.toContain('Waiting for review');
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
    expect(xhtml).not.toContain('ac:name="jira"');
    expect(xhtml.match(/<td><p>FAC-\d+<\/p><\/td>/g)).toHaveLength(report.MAX_BROKEN_ROWS);
  });
});

describe('confluence/publish', () => {
  const ME = '712020:4b1c-9e';
  const BASE = { base: 'https://acme.atlassian.net/wiki' };
  const SPACES = {
    global: [
      { id: '22', key: 'OPS', name: 'Operations', type: 'global' },
      { id: '33', key: 'RO', name: 'Archive', type: 'global' },
    ],
    collaboration: [{ id: '44', key: 'TEAM', name: 'Team room', type: 'collaboration' }],
  };
  const PERSONAL = { id: '11', key: '~7120204b1c9e', name: 'My space', type: 'personal', authorId: ME };
  const OTHERS_PERSONAL = { id: '12', key: '~someoneelse', name: 'Not mine', type: 'personal', authorId: 'other' };

  /** A fake Confluence + Jira site. `pages` = existing pages by title; `post` / `put` override writes. */
  function site({ spaces = SPACES, personal = PERSONAL, pages = [], post, put, readOnly = ['33'], reviewer = true } = {}) {
    m.requestJira.mockImplementation(async (r) => {
      if (r.value.startsWith('/rest/api/3/mypermissions')) {
        const asked = new URL(r.value, 'https://x.invalid').searchParams.get('permissions').split(',');
        return res({ permissions: Object.fromEntries(asked.map((p) => [p, { havePermission: p === 'BROWSE_PROJECTS' || reviewer }])) });
      }
      if (r.value === '/rest/api/3/myself') return res({ accountId: ME });
      if (r.value === '/rest/api/3/serverInfo') return res({ baseUrl: 'https://acme.atlassian.net' });
      return res({ key: 'FAC', name: 'Facilities' });
    });
    m.requestConfluence.mockImplementation(async (r, init = {}) => {
      const url = new URL(r.value, 'https://x.invalid');
      const q = url.searchParams;
      if (url.pathname === '/wiki/api/v2/spaces') {
        if (q.get('keys')) {
          const keys = q.get('keys').split(',');
          const all = [...Object.values(spaces).flat(), ...(personal ? [personal] : []), OTHERS_PERSONAL];
          return res({ results: all.filter((s) => keys.includes(s.key) && (!q.get('type') || s.type === q.get('type'))), _links: BASE });
        }
        if (q.get('type') === 'knowledge_base') return res({ message: 'bad enum' }, 400);
        return res({ results: spaces[q.get('type')] ?? [], _links: BASE });
      }
      const ops = url.pathname.match(/^\/wiki\/api\/v2\/spaces\/(\d+)\/operations$/);
      if (ops) {
        return res({
          operations: readOnly.includes(ops[1]) ? [{ operation: 'read', targetType: 'space' }] : [{ operation: 'create', targetType: 'page' }],
        });
      }
      if (url.pathname === '/wiki/api/v2/pages' && !init.method) {
        return res({ results: pages.filter((p) => p.title === q.get('title') && p.spaceId === q.get('space-id')) });
      }
      if (url.pathname === '/wiki/api/v2/pages' && init.method === 'POST') {
        if (post) return post(JSON.parse(init.body));
        return res({ id: '999', version: { number: 1 }, _links: { webui: '/spaces/OPS/pages/999/Report', base: BASE.base } });
      }
      const pid = url.pathname.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/);
      if (pid && init.method === 'PUT') {
        if (put) return put(JSON.parse(init.body));
        const v = JSON.parse(init.body).version.number;
        return res({ id: pid[1], version: { number: v }, _links: { webui: `/spaces/OPS/pages/${pid[1]}` } });
      }
      throw new Error(`unexpected ${init.method ?? 'GET'} ${r.value}`);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    m.audit.buildAuditReport.mockResolvedValue({ run: RUN, items: ITEMS, summary: SUMMARY });
  });

  it('lists site spaces by name plus only the caller\'s own personal space, with create-page permission', async () => {
    site();
    const { spaces, base, truncated } = await publish.listSpaces();
    expect(base).toBe('https://acme.atlassian.net/wiki');
    expect(truncated).toBe(false);
    expect(spaces.map((s) => s.key)).toEqual(['RO', 'OPS', 'TEAM', '~7120204b1c9e']);
    expect(spaces.map((s) => s.canCreatePage)).toEqual([false, true, true, true]);
    expect(spaces.at(-1).mine).toBe(true);
    expect(spaces.some((s) => s.key === '~someoneelse')).toBe(false);
    // Spaces are queried per type, never the unfiltered list that mixes in other people's personal spaces.
    const listCalls = m.requestConfluence.mock.calls.map(([r]) => r.value).filter((v) => v.startsWith('/wiki/api/v2/spaces?') && !v.includes('keys='));
    expect(listCalls.every((v) => /type=(global|collaboration|knowledge_base)/.test(v))).toBe(true);
  });

  it('follows _links.next cursors and caps the list', async () => {
    site();
    let calls = 0;
    m.requestConfluence.mockImplementation(async (r) => {
      const url = new URL(r.value, 'https://x.invalid');
      if (url.pathname.endsWith('/operations')) return res({ operations: [{ operation: 'create', targetType: 'page' }] });
      if (url.searchParams.get('keys')) return res({ results: [] });
      if (url.searchParams.get('type') !== 'global') return res({ results: [] });
      calls++;
      const n = Number(url.searchParams.get('cursor') ?? 0);
      const results = Array.from({ length: 100 }, (_, i) => ({ id: String(n * 100 + i + 1), key: `S${n * 100 + i}`, name: `Space ${String(n * 100 + i).padStart(4, '0')}`, type: 'global' }));
      return res({ results, _links: { next: `/wiki/api/v2/spaces?type=global&cursor=${n + 1}`, base: BASE.base } });
    });
    const { spaces, truncated } = await publish.listSpaces();
    expect(calls).toBe(2);
    expect(spaces).toHaveLength(publish.MAX_SPACES);
    expect(truncated).toBe(true);
    expect(spaces.filter((s) => s.canCreatePage === true)).toHaveLength(publish.MAX_PERMISSION_PROBES);
    expect(spaces.at(-1).canCreatePage).toBeNull(); // not probed: shown with a hint in the UI
    expect(publish.nextCursor({ _links: { next: '/wiki/api/v2/spaces?cursor=abc%3D' } })).toBe('abc=');
    expect(publish.nextCursor({})).toBeNull();
  });

  it('never picks a space on its own: no space key means nothing is published', async () => {
    site();
    const err = await publish.publishReport({ projectKey: 'FAC' }).catch((e) => e);
    expect(err.code).toBe('SPACE_REQUIRED');
    expect(err.message).toMatch(/Everyone who can view that space/);
    expect(m.requestConfluence).not.toHaveBeenCalled();
  });

  it('creates a new page in the chosen space', async () => {
    site();
    const out = await publish.publishReport({ projectKey: 'fac', spaceKey: 'OPS', now: new Date('2026-12-17T12:00:00Z') });
    expect(out).toMatchObject({
      url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/999/Report',
      pageId: '999',
      title: 'Ghostline fix quality report: FAC, 2026-12-17',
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
    expect(search).toContain('title=Ghostline+fix+quality+report%3A+FAC%2C+');
  });

  it('dates the page in the publisher\'s time zone, so 7pm and 9pm Eastern update one page', async () => {
    const pages = [{ id: '555', spaceId: '22', title: 'Ghostline fix quality report: FAC, 2026-12-17', version: { number: 1 } }];
    site({ pages });
    const out = await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS', timeZone: 'America/New_York', now: new Date('2026-12-18T02:00:00Z') });
    expect(out).toMatchObject({ created: false, pageId: '555', title: pages[0].title });
    const put = m.requestConfluence.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(put[1].body).body.value).toContain('2026-12-17 21:00 EST');
  });

  it('updates the existing page for today with version + 1', async () => {
    site({ pages: [{ id: '555', spaceId: '22', title: 'Ghostline fix quality report: FAC, 2026-12-17', version: { number: 4 } }] });
    const out = await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS', now: new Date('2026-12-17T08:00:00Z') });
    expect(out).toMatchObject({ created: false, version: 5, pageId: '555', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/555' });
    const put = m.requestConfluence.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(put[0].value).toBe('/wiki/api/v2/pages/555');
    expect(JSON.parse(put[1].body)).toMatchObject({ id: '555', status: 'current', version: { number: 5 } });
  });

  it('recovers from a title collision (HTTP 400) by updating the page that appeared', async () => {
    const pages = [];
    site({
      pages,
      post: () => {
        // Someone else published the same report a moment earlier.
        pages.push({ id: '777', spaceId: '22', title: 'Ghostline fix quality report: FAC, 2026-12-17', version: { number: 1 } });
        return res({ message: 'A page with this title already exists' }, 400);
      },
    });
    const out = await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS', now: new Date('2026-12-17T08:00:00Z') });
    expect(out).toMatchObject({ created: false, pageId: '777', version: 2 });
  });

  it('names the hidden title collision and the edit restriction instead of generic errors', async () => {
    site({ post: () => res({}, 400) });
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS' })).rejects.toThrow(/already exists there but you can't see or edit it/);
    site({ pages: [{ id: '555', spaceId: '22', title: buildReportTitle('FAC', new Date()), version: { number: 1 } }], put: () => res({}, 403) });
    const err = await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS' }).catch((e) => e);
    expect(err.message).toMatch(/can't edit the existing report page/);
    expect(err.message).not.toMatch(/connected to Confluence/);
  });

  it('links issues via the Jira site URL when Confluence gives no base', async () => {
    site();
    m.requestConfluence.mockImplementation(async (r, init = {}) => {
      if (r.value.startsWith('/wiki/api/v2/spaces?')) return res({ results: [SPACES.global[0]] });
      if (r.value.endsWith('/operations')) return res({ operations: [{ operation: 'create', targetType: 'page' }] });
      if (r.value.startsWith('/wiki/api/v2/pages?')) return res({ results: [] });
      if (init.method === 'POST') return res({ id: '1', version: { number: 1 } });
      throw new Error('unexpected');
    });
    await publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS' });
    const post = m.requestConfluence.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(post[1].body).body.value).toContain('<a href="https://acme.atlassian.net/browse/FAC-1">FAC-1</a>');
  });

  it('refuses spaces the user cannot write to, invalid input, and projects with no audit', async () => {
    site();
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'RO' })).rejects.toThrow(/permission to create pages/);
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'bad key!' })).rejects.toThrow(/valid Confluence space key/);
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS', parentId: 'abc' })).rejects.toThrow(/isn't a Confluence page ID/);
    m.audit.buildAuditReport.mockResolvedValueOnce({ run: null, items: [], summary: {} });
    await expect(publish.publishReport({ projectKey: 'FAC', spaceKey: 'OPS' })).rejects.toThrow(/No audit has been run/);
    expect(m.requestConfluence.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('explains Confluence auth failures and thrown requests without leaking bodies', async () => {
    site();
    m.requestConfluence.mockResolvedValue(res({ message: 'secret detail' }, 401));
    await expect(publish.listSpaces()).rejects.toThrow(/connected to Confluence/);
    m.requestConfluence.mockRejectedValue(new Error('permission-scope-required'));
    await expect(publish.listSpaces()).rejects.toThrow(/couldn't reach Confluence/);
    expect(publish.explainStatus(403, 'x')).toMatch(/don't have permission/);
    expect(publish.explainStatus(400, 'x')).toMatch(/HTTP 400/);
    expect(publish.explainStatus(404, 'x')).toMatch(/wasn't found, or you don't have access/);
    expect(publish.explainStatus(500, 'x')).toMatch(/HTTP 500/);
  });

  it('builds page URLs from absolute and relative webui links', () => {
    expect(publish.pageUrl({ _links: { webui: 'https://a.net/x' } }, '')).toBe('https://a.net/x');
    expect(publish.pageUrl({ id: '7', _links: {} }, 'https://a.net/wiki')).toBe('https://a.net/wiki/pages/viewpage.action?pageId=7');
    expect(publish.pageUrl({}, '')).toBeNull();
  });

  it('the real route rejects path manipulation in ids', async () => {
    const { route } = await import('@forge/api');
    expect(() => route`/wiki/api/v2/pages/${'1/../2'}`).toThrow(/path manipulation/);
    expect(publish.personalSpaceKeys('712020:4b1c-9e')).toEqual(['~712020:4b1c-9e', '~7120204b1c-9e', '~7120204b1c9e'].filter((k) => publish.SPACE_KEY_RE.test(k)));
  });

  describe('resolver + rovo surfaces', () => {
    it('registers listConfluenceSpaces, publishReport and getConfluenceStatus, returning {error} instead of throwing', async () => {
      const defs = {};
      registerConfluence({ define: (name, fn) => (defs[name] = fn) });
      expect(Object.keys(defs)).toEqual(['listConfluenceSpaces', 'publishReport', 'getConfluenceStatus']);

      // getConfluenceStatus: Jira-only install (Forge throws / 401 / 403) hides the button; other failures don't.
      m.requestConfluence.mockRejectedValueOnce(new Error('permission-scope-required'));
      expect(await defs.getConfluenceStatus({ payload: {} })).toMatchObject({ enabled: false, reason: expect.any(String) });
      m.requestConfluence.mockResolvedValueOnce(res({}, 403));
      expect((await defs.getConfluenceStatus({ payload: {} })).enabled).toBe(false);
      m.requestConfluence.mockResolvedValueOnce(res({}, 503));
      expect(await defs.getConfluenceStatus({ payload: {} })).toEqual({ enabled: true });

      site();
      expect(await defs.getConfluenceStatus({ payload: {} })).toEqual({ enabled: true });
      const list = await defs.listConfluenceSpaces({ payload: { projectKey: 'FAC' } });
      expect(list.spaces.map((s) => s.key)).toEqual(['OPS', 'TEAM', '~7120204b1c9e']);
      expect(list.defaultSpaceKey).toBe('~7120204b1c9e'); // own personal space: least exposure
      expect(list.spaces.at(-1).mine).toBe(true);

      const missing = await defs.publishReport({ payload: { projectKey: 'FAC' } });
      expect(missing.error).toMatch(/Select the Confluence space/);

      m.requestConfluence.mockResolvedValue(res({}, 403));
      const err = await defs.publishReport({ payload: { projectKey: 'FAC', spaceKey: 'OPS', timeZone: 'Europe/Berlin' } });
      expect(err.error).toMatch(/HTTP 403/);
    });

    it('refuses listing spaces, publishing and the Rovo action to a caller who is not a reviewer, before touching Confluence', async () => {
      const defs = {};
      registerConfluence({ define: (name, fn) => (defs[name] = fn) });
      site({ reviewer: false });
      const refused = /Publishing to Confluence needs the Administer Projects permission on FAC/;
      expect((await defs.listConfluenceSpaces({ payload: { projectKey: 'FAC' } })).error).toMatch(refused);
      expect((await defs.listConfluenceSpaces({ payload: {} })).error).toEqual(expect.any(String));
      expect((await defs.publishReport({ payload: { projectKey: 'FAC', spaceKey: 'OPS' } })).error).toMatch(refused);
      await expect(publishAuditReport({ projectKey: 'fac' })).rejects.toThrow(refused);
      await expect(publishAuditReport({ projectKey: 'fac', spaceKey: 'OPS' })).rejects.toThrow(refused);
      // Only the Confluence-enabled probe ran; no space was listed and nothing was written.
      const paths = m.requestConfluence.mock.calls.map(([r]) => r.value);
      expect(paths.every((v) => v.startsWith('/wiki/api/v2/spaces?limit=1'))).toBe(true);
    });

    it('getConfluenceStatus tells the audit page whether this caller can publish the project', async () => {
      const defs = {};
      registerConfluence({ define: (name, fn) => (defs[name] = fn) });
      site();
      expect(await defs.getConfluenceStatus({ payload: { projectKey: 'FAC' } })).toEqual({ enabled: true, canPublish: true });
      site({ reviewer: false });
      expect(await defs.getConfluenceStatus({ payload: { projectKey: 'FAC' } })).toEqual({ enabled: true, canPublish: false });
    });

    it('passes the browser time zone through to the page title', async () => {
      const defs = {};
      registerConfluence({ define: (name, fn) => (defs[name] = fn) });
      site();
      const out = await defs.publishReport({ payload: { projectKey: 'FAC', spaceKey: 'OPS', timeZone: 'Pacific/Kiritimati' } });
      const expected = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Kiritimati' });
      expect(out.title).toBe(`Ghostline fix quality report: FAC, ${expected}`);
    });

    it('publish-audit-report without a space key publishes nothing and offers writable spaces', async () => {
      site();
      const out = await publishAuditReport({ projectKey: 'fac' });
      expect(out).toMatchObject({ projectKey: 'FAC', published: false, needsSpaceKey: true });
      expect(out.spaces.map((s) => s.key)).toEqual(['OPS', 'TEAM', '~7120204b1c9e']);
      expect(out.spaces.at(-1).type).toBe('your personal space');
      expect(out.message).toMatch(/Ask the user which/);
      expect(m.requestConfluence.mock.calls.some(([, init]) => init?.method === 'POST' || init?.method === 'PUT')).toBe(false);
    });

    it('publish-audit-report on a Jira-only install returns an error and makes no further Confluence calls', async () => {
      m.requestConfluence.mockRejectedValue(new Error('permission-scope-required'));
      const out = await publishAuditReport({ projectKey: 'fac', spaceKey: 'OPS' });
      expect(out).toEqual({ error: expect.stringMatching(/not enabled/) });
      expect(m.requestConfluence).toHaveBeenCalledTimes(1);
      m.requestConfluence.mockReset();
      m.requestConfluence.mockResolvedValue(res({}, 403));
      expect((await publishAuditReport({ projectKey: 'fac' })).error).toMatch(/not enabled/);
      expect(m.requestConfluence).toHaveBeenCalledTimes(1);
    });

    it('publish-audit-report with a space key returns a compact result', async () => {
      site();
      const out = await publishAuditReport({ projectKey: 'fac', spaceKey: 'OPS' });
      expect(out).toMatchObject({ projectKey: 'FAC', published: true, action: 'created', spaceKey: 'OPS', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/999/Report' });
      expect(out.message).toContain('Published');
      await expect(publishAuditReport({})).rejects.toThrow(/project key/);
    });
  });
});

describe('manifest wiring for publish-audit-report', () => {
  it('declares the action and exposes it to the agent, skill and MCP server, without Confluence scopes (multi-product disabled on purpose)', async () => {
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
    for (const s of ['read:space:confluence', 'read:page:confluence', 'write:page:confluence']) expect(mf.permissions.scopes).not.toContain(s);
    const actionsSrc = readFileSync(new URL('../src/rovo/actions.js', import.meta.url), 'utf8');
    expect(actionsSrc).toMatch(/'publish-audit-report': publishAuditReport/);
  });
});
