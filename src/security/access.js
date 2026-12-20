// Caller authorization helpers (security review). Every check runs AS THE CALLING USER, so Jira
// applies its own permission schemes and issue security levels; the app identity is never trusted to
// decide what a person may see or do.
//
//   userPermissions   one /mypermissions call, every requested key -> boolean (cached per invocation)
//   canBrowseIssue    the caller can see this work item (issue security included)
//   canReview         the caller may act as a Ghostline reviewer (project admin or Jira admin)
//   visibleIssueKeys  bulk: which of these keys the caller can see (asUser bulkfetch, mypermissions fallback)
//
// One lookup runs as the app: realProjects, which only tells a work item key from a look-alike (an
// equipment tag such as AHU-2) before redactInvisibleKeys rewrites it. It shows nobody anything.
//
// Pass the same `cache` (createAccessCache()) to every call of one resolver invocation so a key is
// checked once; never share a cache between invocations (it is per user).
import api, { route } from '@forge/api';

/** Project permission that marks a reviewer / auditor (a project admin); Jira admins always qualify. */
export const REVIEWER_PERMISSION = 'ADMINISTER_PROJECTS';
export const GLOBAL_ADMIN_PERMISSION = 'ADMINISTER';
const BULK_FETCH_MAX = 100;
const ISSUE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export const createAccessCache = () => new Map();

/**
 * The caller's permissions as `{ PERM: boolean }`. Pass at most one of issueKey / projectKey
 * (neither = global context). Any failure (no user, 404 for an issue the caller cannot see) is all-false.
 */
export async function userPermissions({ issueKey, projectKey } = {}, permissions = [], cache = null) {
  const perms = [...new Set(permissions)].sort();
  const cacheKey = `perm|${issueKey ?? ''}|${projectKey ?? ''}|${perms.join(',')}`;
  if (cache?.has(cacheKey)) return cache.get(cacheKey);
  const run = (async () => {
    const none = Object.fromEntries(perms.map((p) => [p, false]));
    if (!perms.length) return none;
    try {
      const params = new URLSearchParams({ permissions: perms.join(',') });
      if (issueKey) params.set('issueKey', issueKey);
      if (projectKey) params.set('projectKey', projectKey);
      const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${params}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res?.ok) return none;
      const body = await res.json();
      return Object.fromEntries(perms.map((p) => [p, body?.permissions?.[p]?.havePermission === true]));
    } catch {
      return none;
    }
  })();
  cache?.set(cacheKey, run);
  return run;
}

/** True when the caller can see this work item (Jira answers 404 on /mypermissions?issueKey otherwise). */
export async function canBrowseIssue(issueKey, cache = null) {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) return false;
  return (await userPermissions({ issueKey }, ['BROWSE_PROJECTS'], cache)).BROWSE_PROJECTS === true;
}

/** True when the caller can browse the project. */
export async function canBrowseProject(projectKey, cache = null) {
  if (!projectKey) return false;
  return (await userPermissions({ projectKey }, ['BROWSE_PROJECTS'], cache)).BROWSE_PROJECTS === true;
}

/** True when the caller holds the Jira global ADMINISTER permission. */
export async function isJiraAdmin(cache = null) {
  return (await userPermissions({}, [GLOBAL_ADMIN_PERMISSION], cache))[GLOBAL_ADMIN_PERMISSION] === true;
}

/**
 * Reviewer / auditor authority over a work item or project: project admin (ADMINISTER_PROJECTS)
 * or Jira admin. Technicians and contractors (BROWSE + EDIT only) do not qualify.
 */
export async function canReview({ issueKey, projectKey } = {}, cache = null) {
  const scope = issueKey ? { issueKey } : { projectKey };
  const p = await userPermissions(scope, ['BROWSE_PROJECTS', REVIEWER_PERMISSION], cache);
  if (p.BROWSE_PROJECTS && p[REVIEWER_PERMISSION]) return true;
  return p.BROWSE_PROJECTS === true && (await isJiraAdmin(cache));
}

async function bulkVisible(keys) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/bulkfetch`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ issueIdsOrKeys: keys, fields: ['project'] }),
  });
  if (!res?.ok) return null;
  const body = await res.json().catch(() => null);
  if (!Array.isArray(body?.issues)) return null;
  return new Set(body.issues.map((i) => String(i?.key ?? '').toUpperCase()).filter(Boolean));
}

/**
 * The subset of `keys` the calling user can see. One asUser bulk fetch per 100 keys (issue security
 * applies); if that endpoint fails, falls back to a per-key /mypermissions check. Fails closed: a key
 * that cannot be checked is treated as invisible.
 */
export async function visibleIssueKeys(keys, cache = null) {
  const wanted = [...new Set((keys ?? []).map((k) => String(k ?? '').toUpperCase()).filter((k) => ISSUE_KEY_RE.test(k)))];
  const out = new Set();
  const todo = [];
  for (const k of wanted) {
    const hit = cache?.get(`vis|${k}`);
    if (hit === true) out.add(k);
    else if (hit !== false) todo.push(k);
  }
  for (let i = 0; i < todo.length; i += BULK_FETCH_MAX) {
    const chunk = todo.slice(i, i + BULK_FETCH_MAX);
    let seen = null;
    try {
      seen = await bulkVisible(chunk);
    } catch {
      seen = null;
    }
    if (!seen) {
      seen = new Set();
      let next = 0;
      const worker = async () => {
        while (next < chunk.length) {
          const k = chunk[next++];
          if (await canBrowseIssue(k, cache)) seen.add(k);
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, chunk.length) }, worker));
    }
    for (const k of chunk) {
      const ok = seen.has(k);
      cache?.set(`vis|${k}`, ok);
      if (ok) out.add(k);
    }
  }
  return out;
}

const KEY_IN_TEXT_RE = /\b[A-Z][A-Z0-9_]+-\d+\b/g;
/** Look-alike tokens in prose that are never work item keys (UTF-8, ISO-8601, SHA-256, ...). */
const NOT_A_PROJECT = new Set(['UTF', 'ISO', 'SHA', 'MD', 'RFC', 'CVE', 'COVID', 'MP', 'HTTP', 'TLS', 'IPV', 'PM', 'AM', 'GPT', 'RGB', 'JPEG', 'H']);
const isKeyLike = (k) => !NOT_A_PROJECT.has(k.split('-')[0]);

const PROJECT_SEARCH_MAX = 50;

/**
 * Which of these project keys are real Jira projects, or null when that can't be told. Asked as the app,
 * 50 keys a request: a facilities site is full of tags shaped like work item keys (AHU-2, CHW-PR-112),
 * and a tag is no more visible to the caller than a hidden work item is. The app's answer only widens or
 * narrows what counts as a key; what the caller may see is still the caller's own check.
 */
async function realProjects(prefixes, cache = null) {
  const out = new Set();
  const todo = [];
  for (const p of new Set(prefixes)) {
    const hit = cache?.get(`proj|${p}`);
    if (hit === true) out.add(p);
    else if (hit !== false) todo.push(p);
  }
  for (let i = 0; i < todo.length; i += PROJECT_SEARCH_MAX) {
    const chunk = todo.slice(i, i + PROJECT_SEARCH_MAX);
    const params = new URLSearchParams({ maxResults: String(PROJECT_SEARCH_MAX) });
    for (const k of chunk) params.append('keys', k);
    let body = null;
    try {
      const res = await api.asApp().requestJira(route`/rest/api/3/project/search?${params}`, { headers: { Accept: 'application/json' } });
      if (!res?.ok) return null;
      body = await res.json();
    } catch {
      return null;
    }
    // More projects than were asked for: the filter was not applied, so the page proves nothing.
    if (!Array.isArray(body?.values) || body.values.length > chunk.length || Number(body.total) > chunk.length) return null;
    const seen = new Set(body.values.map((p) => String(p?.key ?? '').toUpperCase()));
    for (const k of chunk) {
      const ok = seen.has(k);
      cache?.set(`proj|${k}`, ok);
      if (ok) out.add(k);
    }
  }
  return out;
}

/**
 * Deep-copies `value`, replacing every work item key the caller cannot see (in any string) with
 * `placeholder`, and dropping array entries that are exactly such a key. `allow` keys are kept as-is
 * (e.g. the work item the caller already proved access to).
 * A token the caller cannot see counts as a work item key only when its prefix is a real Jira project
 * (realProjects): "AHU-2" on a site with no AHU project is an equipment tag and stays as written. When
 * the projects can't be read, every such token is redacted (the safe side).
 */
export async function redactInvisibleKeys(value, { allow = [], placeholder = 'another work item', cache = null } = {}) {
  const found = new Set();
  const walk = (v) => {
    if (typeof v === 'string') {
      for (const k of v.match(KEY_IN_TEXT_RE) ?? []) if (isKeyLike(k)) found.add(k);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  const allowed = new Set(allow.map((k) => String(k).toUpperCase()));
  const check = [...found].filter((k) => !allowed.has(k));
  if (!check.length) return value;
  const visible = await visibleIssueKeys(check, cache);
  const unseen = check.filter((k) => !visible.has(k));
  if (!unseen.length) return value;
  const prefixOf = (k) => k.slice(0, k.lastIndexOf('-'));
  const projects = await realProjects(unseen.map(prefixOf), cache);
  const hidden = new Set(projects ? unseen.filter((k) => projects.has(prefixOf(k))) : unseen);
  if (!hidden.size) return value;
  const fix = (v) => {
    if (typeof v === 'string') return v.replace(KEY_IN_TEXT_RE, (k) => (hidden.has(k) ? placeholder : k));
    if (Array.isArray(v)) return v.filter((x) => !(typeof x === 'string' && hidden.has(x))).map(fix);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]));
    return v;
  };
  return fix(value);
}
