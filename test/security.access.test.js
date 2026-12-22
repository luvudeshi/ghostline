import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ requestJira: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route };
});

const { visibleIssueKeys, redactInvisibleKeys, canReview, createAccessCache, userPermissions } = await import('../src/security/access.js');
const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

/**
 * The caller can see FAC-1 and FAC-3 only; holds the permissions in `held`. `projects` are the site's
 * real project keys for the project search (null: the search fails; 'unfiltered': it ignores `keys`).
 */
function jira({ bulkOk = true, held = ['BROWSE_PROJECTS'], projects = null } = {}) {
  const visible = new Set(['FAC-1', 'FAC-3']);
  m.requestJira.mockImplementation(async (r, init) => {
    if (r.value.startsWith('/rest/api/3/project/search')) {
      if (!projects) return jsonRes({}, 500);
      const asked = new URLSearchParams(r.value.split('?')[1]).getAll('keys');
      const values = (projects === 'unfiltered' ? ['FAC', 'HR', 'OPS'] : projects.filter((k) => asked.includes(k))).map((key) => ({ key }));
      return jsonRes({ values, total: values.length, isLast: true });
    }
    if (r.value === '/rest/api/3/issue/bulkfetch') {
      if (!bulkOk) return jsonRes({}, 500);
      const keys = JSON.parse(init.body).issueIdsOrKeys;
      return jsonRes({ issues: keys.filter((k) => visible.has(k)).map((key) => ({ key })), issueErrors: [] });
    }
    if (r.value.startsWith('/rest/api/3/mypermissions')) {
      const q = new URLSearchParams(r.value.split('?')[1]);
      const issueKey = q.get('issueKey');
      if (issueKey && !visible.has(issueKey)) return jsonRes({}, 404);
      return jsonRes({ permissions: Object.fromEntries(q.get('permissions').split(',').map((p) => [p, { havePermission: held.includes(p) }])) });
    }
    return jsonRes({}, 404);
  });
}

beforeEach(() => vi.clearAllMocks());

describe('security/access', () => {
  it('visibleIssueKeys uses one asUser bulk fetch and caches per invocation', async () => {
    jira();
    const cache = createAccessCache();
    expect([...(await visibleIssueKeys(['FAC-1', 'FAC-2', 'fac-3', 'bogus'], cache))].sort()).toEqual(['FAC-1', 'FAC-3']);
    expect(m.requestJira).toHaveBeenCalledTimes(1);
    await visibleIssueKeys(['FAC-1', 'FAC-2'], cache);
    expect(m.requestJira).toHaveBeenCalledTimes(1);
  });

  it('visibleIssueKeys falls back to per-issue /mypermissions and fails closed', async () => {
    jira({ bulkOk: false });
    expect([...(await visibleIssueKeys(['FAC-1', 'FAC-2']))]).toEqual(['FAC-1']);
    m.requestJira.mockRejectedValue(new Error('no user context'));
    expect([...(await visibleIssueKeys(['FAC-1']))]).toEqual([]);
  });

  it('redactInvisibleKeys hides keys the caller cannot see, keeps allowed ones and prose look-alikes', async () => {
    jira({ projects: ['FAC'] });
    const out = await redactInvisibleKeys(
      { issueKey: 'FAC-9', recurrenceOf: ['FAC-2', 'FAC-1'], flags: [{ detail: 'Same photo as FAC-2 (UTF-8 name, ISO-8601 date)' }] },
      { allow: ['FAC-9'] },
    );
    expect(out).toEqual({ issueKey: 'FAC-9', recurrenceOf: ['FAC-1'], flags: [{ detail: 'Same photo as another work item (UTF-8 name, ISO-8601 date)' }] });
  });

  it('redactInvisibleKeys leaves equipment tags alone: only a real project prefix makes a work item key (#450)', async () => {
    jira({ projects: ['FAC', 'SEC'] });
    const text = {
      summary: 'Leak on condensate pipe above AHU-2',
      // The sample set's own tags (static/audit/public/sample/manifest.json): AHU-2-CND, WAL-1-004, CHW-PR-112.
      reasons: [
        'Same chilled water pipe, valve and asset tag CHW-PR-112.',
        'Crack below asset tag WAL-1-004.',
        'The condensate joint tagged AHU-2-CND is dry.',
        'Replaced the RTU-12 belt, as on FAC-2 and SEC-12.',
      ],
      sources: ['FAC-2', 'AHU-2', 'FAC-1'],
    };
    const cache = createAccessCache();
    expect(await redactInvisibleKeys(text, { allow: ['FAC-9'], cache })).toEqual({
      summary: 'Leak on condensate pipe above AHU-2',
      reasons: [
        'Same chilled water pipe, valve and asset tag CHW-PR-112.',
        'Crack below asset tag WAL-1-004.',
        'The condensate joint tagged AHU-2-CND is dry.',
        // FAC-2 is hidden from this caller, and so is SEC-12 in another real project.
        'Replaced the RTU-12 belt, as on another work item and another work item.',
      ],
      sources: ['AHU-2', 'FAC-1'],
    });
    // One bulk fetch as the user, then one project search, asked only about the prefixes nobody could see.
    const searches = m.requestJira.mock.calls.filter(([r]) => r.value.startsWith('/rest/api/3/project/search'));
    expect(searches).toHaveLength(1);
    expect(new URLSearchParams(searches[0][0].value.split('?')[1]).getAll('keys').sort()).toEqual(['AHU', 'FAC', 'PR', 'RTU', 'SEC', 'WAL']);
    // The same invocation asks about a prefix once.
    await redactInvisibleKeys({ note: 'RTU-12 again, and FAC-2' }, { cache });
    expect(m.requestJira.mock.calls.filter(([r]) => r.value.startsWith('/rest/api/3/project/search'))).toHaveLength(1);
  });

  it('redactInvisibleKeys keeps the asset tag of every sample case as written (#450)', async () => {
    jira({ projects: ['FAC', 'GHST'] });
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(readFileSync(new URL('../static/audit/public/sample/manifest.json', import.meta.url), 'utf8'));
    const tags = [...new Set(manifest.cases.map((c) => c.meta.assetTag))];
    expect(tags).toEqual(expect.arrayContaining(['AHU-2-CND', 'WAL-1-004', 'CHW-PR-112']));
    const lines = [...tags.map((t) => `Asset tag ${t} is visible in both photos.`), ...manifest.cases.map((c) => c.meta.summary)];
    expect(lines).toContain('Leak on condensate pipe above AHU-2');
    // A real hidden key next to them is still not named.
    expect(await redactInvisibleKeys({ lines, note: 'Same photo as FAC-2.' })).toEqual({ lines, note: 'Same photo as another work item.' });
  });

  it('redactInvisibleKeys hides keys of a project named like an abbreviation, and keeps the abbreviation elsewhere (#503)', async () => {
    const text = { reasons: ['Same photo as PM-12 and MD-3.', 'Saved as UTF-8 on an ISO-8601 date.'] };
    jira({ projects: ['FAC', 'PM', 'MD'] });
    expect(await redactInvisibleKeys(text)).toEqual({ reasons: ['Same photo as another work item and another work item.', 'Saved as UTF-8 on an ISO-8601 date.'] });
    jira({ projects: ['FAC'] });
    expect(await redactInvisibleKeys(text)).toEqual(text);
  });

  it('redactInvisibleKeys asks nothing about projects when the caller can see every key', async () => {
    jira({ projects: ['FAC'] });
    expect(await redactInvisibleKeys({ reasons: ['Same photo as FAC-1.'] })).toEqual({ reasons: ['Same photo as FAC-1.'] });
    expect(m.requestJira.mock.calls.some(([r]) => r.value.startsWith('/rest/api/3/project/search'))).toBe(false);
  });

  it('redactInvisibleKeys redacts every unseen token when the projects cannot be read, or the search ignored its filter', async () => {
    const text = { reasons: ['RTU-12 belt, as on FAC-2.'] };
    const closed = { reasons: ['another work item belt, as on another work item.'] };
    jira({ projects: null });
    expect(await redactInvisibleKeys(text)).toEqual(closed);
    jira({ projects: 'unfiltered' });
    expect(await redactInvisibleKeys(text)).toEqual(closed);
    m.requestJira.mockImplementation(async (r, init) => {
      if (r.value.startsWith('/rest/api/3/project/search')) throw new Error('no app context');
      return jsonRes({ issues: [], issueErrors: JSON.parse(init.body).issueIdsOrKeys });
    });
    expect(await redactInvisibleKeys(text)).toEqual(closed);
  });

  it('canReview needs Administer Projects (or Jira admin), not just edit rights', async () => {
    jira({ held: ['BROWSE_PROJECTS', 'EDIT_ISSUES'] });
    expect(await canReview({ issueKey: 'FAC-1' })).toBe(false);
    jira({ held: ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'] });
    expect(await canReview({ issueKey: 'FAC-1' })).toBe(true);
    jira({ held: ['BROWSE_PROJECTS', 'ADMINISTER'] });
    expect(await canReview({ projectKey: 'FAC' })).toBe(true);
    // A work item the caller cannot see never grants review rights.
    jira({ held: ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'] });
    expect(await canReview({ issueKey: 'FAC-2' })).toBe(false);
    expect(await userPermissions({ issueKey: 'FAC-2' }, ['BROWSE_PROJECTS'])).toEqual({ BROWSE_PROJECTS: false });
  });
});

describe('audit run lock', () => {
  it('activeRun / snapAuditDays (pure)', async () => {
    const { activeRun, snapAuditDays } = await import('../src/resolvers/audit.js');
    const now = Date.now();
    expect(activeRun({ state: 'running', startedAt: new Date(now - 60e3).toISOString() }, now)).toBe(true);
    expect(activeRun({ state: 'queued', startedAt: new Date(now - 60e3).toISOString() }, now)).toBe(true);
    expect(activeRun({ state: 'done', startedAt: new Date(now - 60e3).toISOString() }, now)).toBe(false);
    expect(activeRun({ state: 'running', startedAt: new Date(now - 3 * 3600e3).toISOString() }, now)).toBe(false);
    // A long run that recorded a work item recently is still active; one silent for 25 min is not.
    const old = { state: 'running', startedAt: new Date(now - 3 * 3600e3).toISOString() };
    expect(activeRun(old, now, new Date(now - 60e3).toISOString())).toBe(true);
    expect(activeRun(old, now, new Date(now - 25 * 60e3).toISOString())).toBe(false);
    expect(activeRun({ ...old, state: 'done' }, now, new Date(now - 60e3).toISOString())).toBe(false);
    expect([1, 30, 31, 180, 181, 3650].map(snapAuditDays)).toEqual([30, 30, 90, 180, 365, 365]);
  });
});
