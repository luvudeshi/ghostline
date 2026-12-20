/**
 * Thin Jira Cloud REST (v3) helpers. Every call goes through `api.asApp()` unless noted,
 * so other modules can `vi.mock('../src/pipeline/jira.js')` and never touch the network.
 *
 * Error policy: helpers that read return null for "not found"; anything else that is
 * unexpected throws a JiraError (status + Jira's own message) so the calling job /
 * resolver can turn it into `{ error }`. `transitionToDone` never throws.
 */
import api, { route } from '@forge/api';
import { ISSUE_PROPERTY_KEY, STATUS } from '../contracts.js';
import { minimizeState } from '../privacy/minimize.js';
import { writeStateSeal } from '../security/stateSeal.js';

export const DEFAULT_ISSUE_FIELDS = [
  'summary',
  'description',
  'reporter',
  'assignee',
  'created',
  'resolutiondate',
  'status',
  'project',
  'issuetype',
  'labels',
  'attachment',
  'comment',
];

/** Jira caps issue property values at 32 KB. */
const MAX_PROPERTY_BYTES = 32 * 1024;
const SEARCH_HARD_CAP = 1000;
const SEARCH_PAGE_MAX = 100;

export class JiraError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'JiraError';
    this.status = status;
  }
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

/** Extracts a readable message from a Jira error response without ever throwing. */
async function errorText(res) {
  return (await errorDetail(res)).text;
}

/** `{ text, fields }`: errorText's message, and the names of the fields Jira refused (`errors`). Never throws. */
async function errorDetail(res) {
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      const fields = Object.keys(body?.errors ?? {});
      const parts = [
        ...(Array.isArray(body.errorMessages) ? body.errorMessages : []),
        ...Object.values(body.errors ?? {}),
      ].filter(Boolean);
      if (parts.length) return { text: parts.join('; '), fields };
      if (body.message) return { text: String(body.message), fields };
    } catch {
      /* not JSON */
    }
    return { text: text ? text.slice(0, 300) : res.statusText || 'Unknown Jira error', fields: [] };
  } catch {
    return { text: res.statusText || 'Unknown Jira error', fields: [] };
  }
}

async function ensureOk(res, what) {
  if (res.ok) return res;
  const msg = await errorText(res);
  throw new JiraError(`${what} failed (${res.status}): ${msg}`, res.status);
}

async function readJson(res) {
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Retries of a request Jira Cloud answered 429 (rate limited); nothing was done, so it is safe to resend. */
const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_MAX_WAIT_MS = 3000;
const RATE_LIMIT_BASE_WAIT_MS = 1000;

/** Wait before retry `attempt` (0-based): Jira's Retry-After seconds, capped, else 1 s, 2 s. */
export function retryAfterMs(res, attempt = 0) {
  let raw = null;
  try {
    raw = res?.headers?.get?.('retry-after') ?? null;
  } catch {
    raw = null;
  }
  const seconds = raw === null || raw === '' ? NaN : Number(raw);
  const ms = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : RATE_LIMIT_BASE_WAIT_MS * 2 ** attempt;
  return Math.min(RATE_LIMIT_MAX_WAIT_MS, ms);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** api.asApp(), whose requestJira waits and retries when Jira Cloud rate limits the app (HTTP 429). */
function jira() {
  const app = api.asApp();
  return {
    async requestJira(path, init) {
      let res = await app.requestJira(path, init);
      for (let attempt = 0; res?.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt++) {
        await sleep(retryAfterMs(res, attempt));
        res = await app.requestJira(path, init);
      }
      return res;
    },
  };
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export async function getIssue(issueKey, fields = DEFAULT_ISSUE_FIELDS) {
  const res = await jira().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=${fields.join(',')}`,
    { headers: { Accept: 'application/json' } },
  );
  if (res.status === 404) return null;
  await ensureOk(res, `GET issue ${issueKey}`);
  return readJson(res);
}

/**
 * Fetches the issue as the current user. Used as an authorization check for Rovo actions
 * and MCP tools: returns null when the user cannot see the issue (or no user context).
 */
export async function getIssueAsUser(issueKey) {
  let res;
  try {
    res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=${'summary,project,status'}`, {
        headers: { Accept: 'application/json' },
      });
  } catch (err) {
    // No user context / user never granted consent: treat as "cannot see".
    if (err && (err.name === 'NeedsAuthenticationError' || /auth/i.test(String(err.message)))) return null;
    throw err;
  }
  if ([401, 403, 404].includes(res.status)) return null;
  await ensureOk(res, `GET issue ${issueKey} as user`);
  return readJson(res);
}

// ---------------------------------------------------------------------------
// Ghostline issue property
// ---------------------------------------------------------------------------

/** @returns {import('../contracts.js').GhostlineIssueState} */
export function emptyState() {
  return {
    status: STATUS.NONE,
    confidence: null,
    baseline: null,
    verdict: null,
    review: null,
    recurrenceOf: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function getState(issueKey) {
  const res = await jira().requestJira(
    route`/rest/api/3/issue/${issueKey}/properties/${ISSUE_PROPERTY_KEY}`,
    { headers: { Accept: 'application/json' } },
  );
  if (res.status === 404) return null;
  await ensureOk(res, `GET ghostline state of ${issueKey}`);
  const body = await readJson(res);
  return body && body.value && typeof body.value === 'object' ? body.value : null;
}

/**
 * Read-merge-write of the `ghostline` property (shallow merge), stamps `updatedAt`. Every write is
 * minimised (src/privacy/minimize.js): no account IDs or GPS coordinates in the user-readable property.
 * `onlyIf(current)` is decided on the same read the write merges into: when it returns false, nothing
 * is written and the result is null.
 */
export async function setState(issueKey, patch = {}, { onlyIf = null } = {}) {
  const current = (await getState(issueKey)) ?? emptyState();
  if (typeof onlyIf === 'function' && !onlyIf(current)) return null;
  const next = minimizeState({ ...emptyState(), ...current, ...patch, updatedAt: new Date().toISOString() });
  const body = JSON.stringify(next);
  if (Buffer.byteLength(body, 'utf8') > MAX_PROPERTY_BYTES) {
    throw new JiraError(
      `Ghostline state for ${issueKey} is ${Buffer.byteLength(body, 'utf8')} bytes; Jira allows ${MAX_PROPERTY_BYTES}`,
      413,
    );
  }
  const res = await jira().requestJira(
    route`/rest/api/3/issue/${issueKey}/properties/${ISSUE_PROPERTY_KEY}`,
    { method: 'PUT', headers: JSON_HEADERS, body },
  );
  await ensureOk(res, `PUT ghostline state of ${issueKey}`);
  // App-only seal (src/security/stateSeal.js): the Done gate trusts a passing status only when the
  // user-writable property still matches it. A failed seal write fails the gate closed, never open,
  // so one transient KVS error is retried before a verified fix is left blocked at Done.
  await writeStateSeal(issueKey, next)
    .catch(() => writeStateSeal(issueKey, next))
    .catch((e) => console.warn(`[ghostline] could not seal the state of ${issueKey}:`, e?.message ?? e));
  return next;
}

// ---------------------------------------------------------------------------
// Comments, labels, links
// ---------------------------------------------------------------------------

/** Comment property that makes a comment an internal note on a Jira Service Management request. */
const JSM_INTERNAL_COMMENT = Object.freeze({ key: 'sd.public.comment', value: Object.freeze({ internal: true }) });

/**
 * Posts an ADF comment as the app. `internal: true` marks it as an internal note on a Jira Service
 * Management request, so the requester never sees it in the portal. On software and business projects
 * the property has no effect and the comment posts as usual.
 */
export async function addComment(issueKey, adfDoc, { internal = false } = {}) {
  const res = await jira().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ body: adfDoc, ...(internal ? { properties: [JSM_INTERNAL_COMMENT] } : {}) }),
  });
  await ensureOk(res, `POST comment on ${issueKey}`);
  const json = await readJson(res);
  return { id: json?.id ?? null };
}

async function editLabels(issueKey, labels, op) {
  const clean = [...new Set((labels ?? []).map((l) => String(l).trim().replace(/\s+/g, '-')).filter(Boolean))];
  if (!clean.length) return;
  const res = await jira().requestJira(route`/rest/api/3/issue/${issueKey}?notifyUsers=${'false'}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ update: { labels: clean.map((l) => ({ [op]: l })) } }),
  });
  if (res.status === 400 || res.status === 403) {
    // Apps can't suppress notifications on some sites; retry without notifyUsers.
    const retry = await jira().requestJira(route`/rest/api/3/issue/${issueKey}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ update: { labels: clean.map((l) => ({ [op]: l })) } }),
    });
    await ensureOk(retry, `${op} labels on ${issueKey}`);
    return;
  }
  await ensureOk(res, `${op} labels on ${issueKey}`);
}

export async function addLabels(issueKey, labels) {
  return editLabels(issueKey, labels, 'add');
}

export async function removeLabels(issueKey, labels) {
  return editLabels(issueKey, labels, 'remove');
}

export async function linkIssues(inwardKey, outwardKey, typeName = 'Relates') {
  const res = await jira().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      type: { name: typeName },
      inwardIssue: { key: inwardKey },
      outwardIssue: { key: outwardKey },
    }),
  });
  await ensureOk(res, `link ${inwardKey} -> ${outwardKey}`);
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/**
 * Resolution to send with a Done transition whose screen has the field (prefers "Done"), else null.
 * Same choice as the sample installer (src/resolvers/sampleData.js resolutionFieldFor).
 */
export function doneResolution(transition) {
  const field = transition?.fields?.resolution;
  if (!field) return null;
  const allowed = Array.isArray(field.allowedValues) ? field.allowedValues : [];
  const pick =
    allowed.find((v) => String(v?.name).toLowerCase() === 'done') ||
    allowed.find((v) => /fixed|resolved|complete/i.test(String(v?.name))) ||
    allowed[0];
  if (pick?.id) return { id: String(pick.id) };
  return { name: pick?.name || 'Done' };
}

/** transitionToDone as the user, when Jira would not let them set the Done transition's resolution. */
export const RESOLVE_REFUSED =
  "You can't close this work item because setting its resolution needs the Resolve issues permission in this project. Ask someone who has that permission to close it.";

/**
 * Moves the issue to the first transition whose target status is in the `done` category.
 * Never throws: workflow validators (including our own gate) surface as `{ ok:false, error }`.
 * `asUser: true` lists and runs the transition as the calling user, so Jira applies that person's
 * permissions (Resolve issues) and the workflow's conditions, not the app's.
 */
export async function transitionToDone(issueKey, { asUser = false } = {}) {
  try {
    const who = asUser ? api.asUser() : jira();
    // transitions.fields: a Done transition with a Resolution screen (company-managed, e.g. the GHST
    // sample project) needs the resolution sent, or Jira refuses it / leaves the work item unresolved
    // (the audit and the fix-rate gadget only count resolved work items).
    const res = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions?expand=${'transitions.fields'}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, error: `Could not load transitions: ${await errorText(res)}` };
    const { transitions = [] } = (await readJson(res)) ?? {};
    const done = transitions.find((t) => t?.to?.statusCategory?.key === 'done');
    if (!done) {
      return { ok: false, error: 'No transition to a Done status is available from the current status' };
    }
    const resolution = doneResolution(done);
    const post = await who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ transition: { id: done.id }, ...(resolution ? { fields: { resolution } } : {}) }),
    });
    if (!post.ok) {
      const { text, fields } = await errorDetail(post);
      // Jira refuses the resolution field (as if it weren't on the screen) when the user lacks Resolve issues.
      if (asUser && post.status === 400 && fields.includes('resolution')) return { ok: false, error: RESOLVE_REFUSED };
      return { ok: false, error: text };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** POST /rest/api/3/search/jql following nextPageToken; returns at most min(maxResults, 1000) issues. */
export async function searchJql(jql, fields = ['summary'], maxResults = 100) {
  const limit = Math.max(1, Math.min(Number(maxResults) || 100, SEARCH_HARD_CAP));
  const issues = [];
  let nextPageToken;
  do {
    const body = {
      jql,
      fields,
      maxResults: Math.min(SEARCH_PAGE_MAX, limit - issues.length),
      ...(nextPageToken ? { nextPageToken } : {}),
    };
    const res = await jira().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    await ensureOk(res, 'JQL search');
    const json = (await readJson(res)) ?? {};
    issues.push(...(json.issues ?? []));
    nextPageToken = json.isLast === true ? undefined : json.nextPageToken;
    if (!json.issues?.length) break;
  } while (nextPageToken && issues.length < limit);
  return issues.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Raw request helper for sibling modules (attachments.js)
// ---------------------------------------------------------------------------

/** @internal used by attachments.js so all Jira traffic flows through one module. */
export async function requestJiraRaw(path, init) {
  return jira().requestJira(path, init);
}

export { route, ensureOk as ensureJiraOk };

// ---------------------------------------------------------------------------
// ADF
// ---------------------------------------------------------------------------

/**
 * Builds a minimal ADF document. Each entry becomes a paragraph; an entry may also be an
 * array of `{text, bold?, code?, href?}` segments for light formatting.
 */
export function adfText(paragraphs = []) {
  const toNode = (seg) => {
    if (typeof seg === 'string') return { type: 'text', text: seg };
    const marks = [];
    if (seg.bold) marks.push({ type: 'strong' });
    if (seg.code) marks.push({ type: 'code' });
    if (seg.href) marks.push({ type: 'link', attrs: { href: seg.href } });
    return { type: 'text', text: String(seg.text ?? ''), ...(marks.length ? { marks } : {}) };
  };
  const content = (Array.isArray(paragraphs) ? paragraphs : [paragraphs])
    .filter((p) => p !== null && p !== undefined && p !== '')
    .map((p) => {
      const segs = (Array.isArray(p) ? p : [p]).map(toNode).filter((n) => n.text !== '');
      return segs.length ? { type: 'paragraph', content: segs } : { type: 'paragraph' };
    });
  return { type: 'doc', version: 1, content };
}
