// Backfill: publish every existing Ghostline verdict into the Teamwork Graph.
//
// Used (1) right after an admin creates the connection (time-boxed, from onConnectionChange) and
// (2) on demand from the audit page / resolvers for one project. One JQL search returns the issues
// together with their `ghostline` property, so a backfill of N work items costs ~N/100 Jira calls
// plus N/100 setObjects calls.
import { requestJiraRaw, route, getState } from '../pipeline/jira.js';
import { ISSUE_PROPERTY_KEY } from '../contracts.js';
import { buildEvidenceObject, resolveBaseUrl, sendObjects, PUBLISHABLE_STATUSES, ISSUE_FIELDS } from './publish.js';
import { getConnection, getStats, recordStats } from './connection.js';

const PROJECT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
export const BACKFILL_MAX = 1000;
export const DEFAULT_BUDGET_MS = 20000;
const PAGE = 100;

const errMsg = (e) => (e && e.message ? String(e.message) : String(e));

/** JQL for every work item that has a publishable Ghostline verdict (optionally one project). */
export function backfillJql(projectKey) {
  if (projectKey != null && projectKey !== '' && !PROJECT_KEY_RE.test(String(projectKey))) {
    throw new Error('A valid Jira project key is required (e.g. FAC).');
  }
  const statuses = PUBLISHABLE_STATUSES.map((s) => `"${s}"`).join(', ');
  const scope = projectKey ? ` AND project = "${String(projectKey).toUpperCase()}"` : '';
  return `ghostlineStatus in (${statuses})${scope} ORDER BY updated DESC`;
}

/** JQL search that also returns the `ghostline` issue property (search/jql `properties`). */
export async function searchWithState(jql, max = BACKFILL_MAX, deadline = Infinity) {
  const limit = Math.max(1, Math.min(Number(max) || BACKFILL_MAX, BACKFILL_MAX));
  const issues = [];
  let nextPageToken;
  do {
    const body = {
      jql,
      fields: ISSUE_FIELDS,
      properties: [ISSUE_PROPERTY_KEY],
      maxResults: Math.min(PAGE, limit - issues.length),
      ...(nextPageToken ? { nextPageToken } : {}),
    };
    const res = await requestJiraRaw(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 200);
      } catch {
        /* ignore */
      }
      throw new Error(`JQL search failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const json = (await res.json()) ?? {};
    issues.push(...(json.issues ?? []));
    nextPageToken = json.isLast === true ? undefined : json.nextPageToken;
    if (!json.issues?.length) break;
  } while (nextPageToken && issues.length < limit && Date.now() < deadline);
  return issues.slice(0, limit);
}

/**
 * Publish all existing verdicts (one project, or every project when projectKey is empty).
 * Never throws. Stops early when the time budget runs out and reports `truncated: true`.
 *
 * @param {{projectKey?:string|null, max?:number, budgetMs?:number, connection?:object}} [opts]
 * @returns {Promise<{ok:boolean, connected:boolean, total:number, published:number, skipped:number,
 *   failed:number, truncated:boolean, errors:string[], error?:string}>}
 */
export async function backfillEvidence({ projectKey = null, max = BACKFILL_MAX, budgetMs = DEFAULT_BUDGET_MS, connection } = {}) {
  const started = Date.now();
  const deadline = started + Math.max(1000, Number(budgetMs) || DEFAULT_BUDGET_MS);
  const result = { ok: false, connected: false, total: 0, published: 0, skipped: 0, failed: 0, truncated: false, errors: [] };
  try {
    const conn = connection ?? (await getConnection());
    if (!conn) {
      return {
        ...result,
        error: 'Teamwork Graph is not connected yet. A site admin creates the connection in Atlassian Administration → Apps → Connected apps → Ghostline → Connections.',
      };
    }
    result.connected = true;
    const issues = await searchWithState(backfillJql(projectKey), max, deadline);
    result.total = issues.length;

    const objects = [];
    for (const issue of issues) {
      if (Date.now() > deadline) {
        result.truncated = true;
        break;
      }
      let state = issue.properties?.[ISSUE_PROPERTY_KEY] ?? null;
      // Some sites omit properties from search; fall back to reading the property directly.
      if (!state) state = await getState(issue.key).catch(() => null);
      const baseUrl = await resolveBaseUrl(issue);
      const obj = buildEvidenceObject({ issue, state, baseUrl });
      if (obj) objects.push(obj);
      else result.skipped++;
    }

    if (objects.length) {
      const sent = await sendObjects(objects, conn.connectionId);
      result.published = sent.accepted;
      result.failed = objects.length - sent.accepted;
      result.errors.push(...sent.errors, ...sent.rejected.slice(0, 10).map((r) => `${r.id}: ${r.error}`));
    }
    result.ok = result.errors.length === 0;
    await recordStats({
      lastBackfill: {
        at: new Date().toISOString(),
        projectKey: projectKey ? String(projectKey).toUpperCase() : null,
        total: result.total,
        published: result.published,
        failed: result.failed,
        truncated: result.truncated,
      },
      ...(result.published ? { lastPublishedAt: new Date().toISOString() } : {}),
      ...(result.errors.length ? { lastError: result.errors[0].slice(0, 300), lastErrorAt: new Date().toISOString() } : {}),
    });
    return result;
  } catch (e) {
    console.warn(`[ghostline] twg: backfill failed: ${errMsg(e)}`);
    return { ...result, error: errMsg(e) };
  }
}

/** Connection + publish status for the UI / agents. Never throws. */
export async function graphStatus() {
  const [conn, stats] = await Promise.all([getConnection(), getStats()]);
  return {
    connected: Boolean(conn),
    connectionName: conn?.name ?? null,
    connectedAt: conn?.connectedAt ?? null,
    lastPublishedAt: stats.lastPublishedAt ?? null,
    lastIssueKey: stats.lastIssueKey ?? null,
    lastError: stats.lastError ?? null,
    lastErrorAt: stats.lastErrorAt ?? null,
    lastBackfill: stats.lastBackfill ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Resolver handlers (wrap with `safe()` where they are defined). Permission: the caller must be able
// to browse the project they publish; the admin already opted in by creating the connection.
// ---------------------------------------------------------------------------------------------

/** `getGraphStatus` resolver. */
export async function handleGetGraphStatus() {
  return graphStatus();
}

/**
 * `publishEvidenceToGraph` resolver: payload { projectKey }.
 * @param {{payload?:{projectKey?:string}}} req
 * @param {(scope:{projectKey:string}, perms:string[]) => Promise<boolean>} hasPermission
 */
export async function handlePublishEvidenceToGraph(req, hasPermission) {
  const projectKey = req?.payload?.projectKey;
  if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
    return { error: 'A valid Jira project key is required (e.g. FAC).' };
  }
  const key = projectKey.toUpperCase();
  if (hasPermission && !(await hasPermission({ projectKey: key }, ['BROWSE_PROJECTS']).catch(() => false))) {
    return { error: `Project ${key} was not found or you do not have access to it.` };
  }
  // Resolvers have 25s; leave headroom for the response.
  return backfillEvidence({ projectKey: key, budgetMs: 18000 });
}
