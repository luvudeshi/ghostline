// Backfill: publish every existing Ghostline verdict into the Teamwork Graph.
//
// Used (1) right after an admin creates the connection (time-boxed, from onConnectionChange) and
// (2) on demand from the audit page / resolvers for one project. One JQL search returns the issues
// together with their `ghostline` property, so a backfill of N work items costs ~N/100 Jira calls
// plus N/100 setObjects calls.
import { requestJiraRaw, route, getState } from '../pipeline/jira.js';
import { ISSUE_PROPERTY_KEY } from '../contracts.js';
import { isProjectOpenToWorkspace } from './audience.js';
import { buildEvidenceObject, resolveBaseUrl, sendObjects, removeEvidence, isSecurityRestricted, PUBLISHABLE_STATUSES, ISSUE_FIELDS } from './publish.js';
import { getConnection, getStats, recordStats } from './connection.js';
import { excludeLivecheck } from '../pipeline/livecheck.js';
import { recordProblem, moveLookups } from '../rovo/trust.js';
import { graphSealMatches } from '../security/stateSeal.js';

const PROJECT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
export const BACKFILL_MAX = 1000;
export const DEFAULT_BUDGET_MS = 20000;
export const RESOLVER_BUDGET_MS = 18000;
/** Share of the budget the JQL search may use, and the point after which no more objects are built. */
const SEARCH_SHARE = 0.5;
const BUILD_SHARE = 0.6;
const PAGE = 100;

const errMsg = (e) => (e && e.message ? String(e.message) : String(e));

/** JQL for every work item that has a publishable Ghostline verdict (optionally one project). */
export function backfillJql(projectKey) {
  if (projectKey != null && projectKey !== '' && !PROJECT_KEY_RE.test(String(projectKey))) {
    throw new Error('A valid Jira project key is required (e.g. FAC).');
  }
  const statuses = PUBLISHABLE_STATUSES.map((s) => `"${s}"`).join(', ');
  const scope = projectKey ? ` AND project = "${String(projectKey).toUpperCase()}"` : '';
  // Live-check work items (tools/live-check) are never published (buildEvidenceObject also drops them).
  return excludeLivecheck(`ghostlineStatus in (${statuses})${scope} ORDER BY updated DESC`);
}

/**
 * JQL search that also returns the `ghostline` issue property (search/jql `properties`).
 * Skips the first `skip` matches (resume after a truncated run; search/jql has no startAt), then
 * stops at `max` issues or at `deadline`; `more` is true when matching issues were left unfetched.
 * @returns {Promise<{issues:object[], more:boolean}>}
 */
export async function searchWithState(jql, max = BACKFILL_MAX, deadline = Infinity, skip = 0) {
  const offset = Math.max(0, Math.floor(Number(skip) || 0));
  const limit = offset + Math.max(1, Math.min(Number(max) || BACKFILL_MAX, BACKFILL_MAX));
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
      throw new Error(`Jira's search didn't answer (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const json = (await res.json()) ?? {};
    issues.push(...(json.issues ?? []));
    nextPageToken = json.isLast === true ? undefined : json.nextPageToken;
    if (!json.issues?.length) {
      nextPageToken = undefined;
      break;
    }
  } while (nextPageToken && issues.length < limit && Date.now() < deadline);
  return { issues: issues.slice(offset, limit), more: Boolean(nextPageToken) || issues.length > limit };
}

/** A truncated run of the same scope within this window is continued instead of restarted. */
export const RESUME_WINDOW_MS = 6 * 3600 * 1000;

/** Offset to continue from, when the previous bulk publish of the same scope stopped early. Pure. */
export function resumeOffset(lastBackfill, projectKey, now = Date.now()) {
  const scope = projectKey ? String(projectKey).toUpperCase() : null;
  if (!lastBackfill?.truncated || (lastBackfill.projectKey ?? null) !== scope) return 0;
  const n = Math.floor(Number(lastBackfill.resumeOffset) || 0);
  const at = Date.parse(lastBackfill.at || '');
  if (n <= 0 || !Number.isFinite(at) || now - at > RESUME_WINDOW_MS) return 0;
  return n;
}

/**
 * Publish all existing verdicts (one project, or every project when projectKey is empty).
 * Never throws. The whole run (search, build AND setObjects) stays inside `budgetMs`; when the budget
 * or BACKFILL_MAX runs out first it reports `truncated: true` (run it again to publish the rest).
 * Work items under an issue-security level, or in a project not open to the whole workspace, are skipped (`restricted` counts both): the graph objects are
 * workspace-visible. Work items of a project that is no longer open to the whole workspace have their
 * evidence retracted (`retractFailed` counts retractions that failed, which also makes `ok` false), so re-running backfill heals a scheme that was later restricted.
 *
 * A truncated run records `resumeOffset` (how many matches, newest first, it got through); the next run
 * of the same scope within RESUME_WINDOW_MS continues from there, so "publish again" makes progress.
 *
 * @param {{projectKey?:string|null, max?:number, budgetMs?:number, connection?:object, resume?:boolean}} [opts]
 * @returns {Promise<{ok:boolean, connected:boolean, total:number, published:number, skipped:number,
 *   restricted:number, failed:number, retractFailed:number, truncated:boolean, resumedFrom:number, errors:string[], error?:string}>}
 */
export async function backfillEvidence({ projectKey = null, max = BACKFILL_MAX, budgetMs = DEFAULT_BUDGET_MS, connection, resume = true } = {}) {
  const started = Date.now();
  const deadline = started + Math.max(1000, Number(budgetMs) || DEFAULT_BUDGET_MS);
  const budget = deadline - started;
  const result = { ok: false, connected: false, total: 0, published: 0, skipped: 0, restricted: 0, failed: 0, retractFailed: 0, truncated: false, resumedFrom: 0, errors: [] };
  try {
    const conn = connection ?? (await getConnection());
    if (!conn) {
      return {
        ...result,
        error: 'Teamwork Graph is not connected yet. A site admin creates the connection in Atlassian Administration → Apps → Connected apps → Ghostline → Connections.',
      };
    }
    result.connected = true;
    const skip = resume ? resumeOffset((await getStats()).lastBackfill, projectKey, started) : 0;
    result.resumedFrom = skip;
    const { issues, more } = await searchWithState(backfillJql(projectKey), max, started + budget * SEARCH_SHARE, skip);
    result.total = issues.length;
    result.truncated ||= more;

    const buildDeadline = started + budget * BUILD_SHARE;
    const objects = [];
    const objectIssueIndex = []; // objects[i] was built from issues[objectIssueIndex[i]]
    let handled = issues.length; // issues this run got through (for resumeOffset)
    const lookups = moveLookups();
    const open = new Map(); // one audience check per project per run
    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i];
      if (Date.now() > buildDeadline) {
        result.truncated = true;
        handled = i;
        break;
      }
      if (isSecurityRestricted(issue)) {
        result.restricted++;
        continue;
      }
      const pk = issue.fields?.project?.key ?? projectKey;
      if (!open.has(pk)) open.set(pk, await isProjectOpenToWorkspace(pk));
      if (!open.get(pk)) {
        // Heals a scheme that went from workspace-wide to restricted: pull anything published earlier.
        if (await removeEvidence(issue, conn.connectionId)) result.restricted++;
        else {
          // Still workspace-visible: report it instead of counting it as handled.
          result.retractFailed++;
          result.errors.push(`${issue.key}: could not retract evidence from the Teamwork Graph`);
        }
        continue;
      }
      let state = issue.properties?.[ISSUE_PROPERTY_KEY] ?? null;
      // Some sites omit properties from search; fall back to reading the property directly.
      if (!state) state = await getState(issue.key).catch(() => null);
      // The property is user-writable: publish only a record that matches Ghostline's own seal, text included.
      if (await recordProblem(issue.key, state, lookups, graphSealMatches)) {
        result.skipped++;
        continue;
      }
      const baseUrl = await resolveBaseUrl(issue);
      const obj = buildEvidenceObject({ issue, state, baseUrl });
      if (obj) {
        objects.push(obj);
        objectIssueIndex.push(i);
      } else result.skipped++;
    }

    if (objects.length) {
      const sent = await sendObjects(objects, conn.connectionId, { deadline, operationType: 'BACKFILL' });
      result.published = sent.accepted;
      result.failed = objects.length - sent.unsent - sent.accepted;
      if (sent.unsent) {
        result.truncated = true;
        handled = Math.min(handled, objectIssueIndex[objects.length - sent.unsent]);
      }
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
        restricted: result.restricted,
        retractFailed: result.retractFailed,
        truncated: result.truncated,
        ...(result.truncated ? { resumeOffset: skip + handled } : {}),
        ...(skip ? { resumedFrom: skip } : {}),
      },
      ...(result.published ? { lastPublishedAt: new Date().toISOString() } : {}),
      ...(result.errors.length
        ? {
            lastError: result.errors[0].slice(0, 300),
            lastErrorAt: new Date().toISOString(),
            lastErrorIssueKey: null,
            lastErrorProjectKey: projectKey ? String(projectKey).toUpperCase() : null,
          }
        : {}),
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
    lastErrorIssueKey: stats.lastErrorIssueKey ?? null,
    lastErrorProjectKey: stats.lastErrorProjectKey ?? null,
    lastBackfill: stats.lastBackfill ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Resolver handlers (wrap with `safe()` where they are defined). Permission: publishing is for Jira
// admins who can browse the project. Published objects are workspace-scoped (ATLASSIAN_WORKSPACE, see
// buildEvidenceObject), so whoever publishes decides what everyone who can see Teamwork Graph objects reads.
// ---------------------------------------------------------------------------------------------

const projectOf = (issueKey) => (typeof issueKey === 'string' && issueKey.includes('-') ? issueKey.split('-')[0].toUpperCase() : null);
export const REDACTED_ERROR = 'The last publish reported an error. A Jira admin can see the details here.';

/**
 * Status as the calling user may see it. Jira admins see everything. Other users only see issue keys,
 * project keys and error text for work items / projects they can browse; a site-wide error becomes a
 * generic message. Pure apart from the injected permission check; never throws.
 *
 * @param {object} status  graphStatus() output
 * @param {(scope:{issueKey?:string, projectKey?:string}, perms:string[]) => Promise<boolean>} hasPermission
 */
export async function redactStatusForUser(status, hasPermission) {
  if (!hasPermission || !status) return status;
  const can = (scope, perms) => Promise.resolve(hasPermission(scope, perms)).then(Boolean, () => false);
  if (await can({}, ['ADMINISTER'])) return status;
  const out = { ...status };
  const errKey = status.lastErrorIssueKey ?? null;
  const errProject = status.lastErrorProjectKey ?? projectOf(errKey);
  const bfProject = status.lastBackfill?.projectKey ?? null;
  const [seeLast, seeErr, seeBackfill] = await Promise.all([
    status.lastIssueKey ? can({ issueKey: status.lastIssueKey }, ['BROWSE_PROJECTS']) : true,
    !status.lastError ? true : errKey ? can({ issueKey: errKey }, ['BROWSE_PROJECTS']) : errProject ? can({ projectKey: errProject }, ['BROWSE_PROJECTS']) : false,
    bfProject ? can({ projectKey: bfProject }, ['BROWSE_PROJECTS']) : true,
  ]);
  if (!seeLast) out.lastIssueKey = null;
  if (!seeErr) out.lastError = REDACTED_ERROR;
  if (!seeBackfill) out.lastBackfill = { ...status.lastBackfill, projectKey: null };
  delete out.lastErrorIssueKey;
  delete out.lastErrorProjectKey;
  return out;
}

/**
 * `getGraphStatus` resolver.
 * @param {object} [_req]
 * @param {(scope:{issueKey?:string, projectKey?:string}, perms:string[]) => Promise<boolean>} [hasPermission]
 */
export async function handleGetGraphStatus(_req, hasPermission) {
  const status = await graphStatus();
  if (!hasPermission || !status) return status;
  // One Jira call per distinct check: the admin check is shared by the redaction and `canPublish`.
  const memo = new Map();
  const has = (scope, perms) => {
    const k = JSON.stringify([scope, perms]);
    if (!memo.has(k)) memo.set(k, Promise.resolve().then(() => hasPermission(scope, perms)));
    return memo.get(k);
  };
  const [out, admin] = await Promise.all([redactStatusForUser(status, has), isAdmin(has)]);
  // Whether the caller may use `publishEvidenceToGraph` (the audit page hides the button otherwise).
  return { ...out, canPublish: admin };
}

const GLOBAL_ADMIN = 'ADMINISTER';
/** Jira admin: the global ADMINISTER permission, the same check the admin page's resolvers make. Never throws. */
const isAdmin = (hasPermission) =>
  hasPermission ? Promise.resolve().then(() => hasPermission({}, [GLOBAL_ADMIN])).then(Boolean, () => false) : Promise.resolve(false);
export const PUBLISH_ADMIN_ONLY =
  "Only a Jira admin can publish a project's existing verdicts to the Teamwork Graph: published verdicts can be read by everyone in this workspace who can see Teamwork Graph objects.";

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
  // Fails closed: no permission checker, or one that errors, means no admin.
  const [admin, browse] = await Promise.all([
    isAdmin(hasPermission),
    hasPermission ? Promise.resolve().then(() => hasPermission({ projectKey: key }, ['BROWSE_PROJECTS'])).then(Boolean, () => false) : false,
  ]);
  if (!admin) return { error: PUBLISH_ADMIN_ONLY, code: 'forbidden' };
  if (!browse) {
    return { error: `Project ${key} wasn't found, or you don't have access to it.` };
  }
  // Resolvers have 25s; the whole backfill (search + setObjects) stays inside this budget and reports
  // `truncated` when more verdicts remain (the button can be pressed again).
  return backfillEvidence({ projectKey: key, budgetMs: RESOLVER_BUDGET_MS });
}
