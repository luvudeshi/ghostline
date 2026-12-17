// Publishes a Ghostline audit as a Confluence "Fix Quality Report" page (Confluence REST v2, as the user).
// Every call runs with the caller's own Confluence permissions (api.asUser()), so a user can only
// publish into spaces they can already create pages in.
//
// Endpoints (scopes from the v2 OpenAPI spec):
//   GET  /wiki/api/v2/spaces                  read:space:confluence
//   GET  /rest/api/3/myself, /serverInfo      read:jira-user, read:jira-work (account id, site URL)
//   GET  /wiki/api/v2/spaces/{id}/operations  read:space:confluence
//   GET  /wiki/api/v2/pages?space-id&title    read:page:confluence
//   POST /wiki/api/v2/pages                   write:page:confluence
//   PUT  /wiki/api/v2/pages/{id}              write:page:confluence
import api, { route } from '@forge/api';
import { buildReportStorage, buildReportTitle, siteRoot, validTimeZone } from './report.js';
import { assertProjectAccess, buildAuditReport } from '../resolvers/audit.js';

export const SPACE_KEY_RE = /^~?[A-Za-z0-9_-]{1,255}$/;
const PAGE_ID_RE = /^\d{1,20}$/;
/** Most spaces offered in the picker (the popover also accepts any space key typed in). */
export const MAX_SPACES = 200;
const SPACES_PAGE_SIZE = 100;
const SPACE_PAGES_PER_TYPE = 4;
/** How many spaces we probe for "can create page" (each probe is one request). */
export const MAX_PERMISSION_PROBES = 40;

export class ConfluenceError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Human-readable error for a failed Confluence call; never leaks response bodies. */
export function explainStatus(status, what) {
  if (status === 401) {
    return (
      `Confluence refused to ${what} (HTTP 401). Ghostline must be connected to Confluence on this site ` +
      '(a site admin connects it under Atlassian Administration → Apps → Ghostline).'
    );
  }
  if (status === 403) {
    return (
      `Confluence refused to ${what} (HTTP 403): you do not have permission for this in that space. ` +
      'If nothing in Confluence works, Ghostline may not be connected to Confluence on this site yet.'
    );
  }
  if (status === 400) return `Confluence rejected the request to ${what} (HTTP 400).`;
  if (status === 404) return `Confluence could not ${what}: the space or page was not found, or you do not have access to it.`;
  if (status === 409) return `Confluence could not ${what}: the page was changed at the same time. Publish again.`;
  if (status === 429) return `Confluence is rate limiting requests. Try again in a minute.`;
  return `Confluence could not ${what} (HTTP ${status}).`;
}

async function confluence(path, what, init = {}) {
  let res;
  try {
    res = await api.asUser().requestConfluence(path, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    });
  } catch (err) {
    // Forge throws (rather than returning 401) when the app lacks a scope or Confluence is not connected.
    console.warn(`[ghostline] confluence ${what} threw:`, err?.message);
    throw new ConfluenceError(
      'Ghostline could not reach Confluence. Make sure Confluence is on this site and Ghostline is connected to it ' +
        '(Atlassian Administration → Apps → Ghostline), then try again.',
      0,
    );
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await res.json()).slice(0, 300);
    } catch {
      /* ignore */
    }
    console.warn(`[ghostline] confluence ${what} failed: HTTP ${res.status} ${detail}`);
    throw new ConfluenceError(explainStatus(res.status, what), res.status);
  }
  return res.status === 204 ? {} : res.json();
}

const toSpace = (s) => ({
  id: String(s.id),
  key: s.key,
  name: s.name ?? s.key,
  type: s.type ?? null,
  authorId: s.authorId ?? null,
});

/** True when the operations list allows creating a page. */
export function canCreatePage(operations) {
  return (operations ?? []).some((o) => o?.operation === 'create' && o?.targetType === 'page');
}

async function probeCreate(space) {
  try {
    const ops = await confluence(route`/wiki/api/v2/spaces/${space.id}/operations`, 'read space permissions');
    return canCreatePage(ops?.operations);
  } catch {
    return null; // unknown
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** The `cursor` query parameter of a v2 `_links.next` URL, or null. */
export function nextCursor(body) {
  const next = body?._links?.next;
  if (typeof next !== 'string' || !next) return null;
  try {
    return new URL(next, 'https://x.invalid').searchParams.get('cursor') || null;
  } catch {
    return null;
  }
}

/**
 * Pages through GET /wiki/api/v2/spaces for one space type (following `_links.next` cursors) until
 * `cap` spaces are collected. Returns { results, base, truncated }.
 */
async function fetchSpacesOfType(type, cap) {
  const results = [];
  let base = '';
  let cursor = null;
  for (let page = 0; page < SPACE_PAGES_PER_TYPE && results.length < cap; page++) {
    const params = new URLSearchParams({ type, status: 'current', sort: 'name', limit: String(SPACES_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    const body = await confluence(route`/wiki/api/v2/spaces?${params}`, 'list spaces');
    base = base || body?._links?.base || '';
    results.push(...(body?.results ?? []));
    cursor = nextCursor(body);
    if (!cursor) return { results: results.slice(0, cap), base, truncated: false };
  }
  return { results: results.slice(0, cap), base, truncated: Boolean(cursor) || results.length > cap };
}

/** The calling user's Atlassian account id (from Jira, which the app can always reach), or null. */
async function currentAccountId() {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    return res.ok ? (await res.json())?.accountId ?? null : null;
  } catch {
    return null;
  }
}

/** Possible keys of a user's personal space ("~" + account id, with or without punctuation). */
export function personalSpaceKeys(accountId) {
  if (!accountId) return [];
  const id = String(accountId);
  return [...new Set([`~${id}`, `~${id.replace(/:/g, '')}`, `~${id.replace(/[^A-Za-z0-9]/g, '')}`])].filter((k) => SPACE_KEY_RE.test(k));
}

/** The caller's own personal space (never somebody else's), or null. */
export async function findMyPersonalSpace(accountId) {
  const keys = personalSpaceKeys(accountId);
  if (!keys.length) return null;
  try {
    const params = new URLSearchParams({ keys: keys.join(','), type: 'personal', status: 'current', limit: '5' });
    const body = await confluence(route`/wiki/api/v2/spaces?${params}`, 'find your personal space');
    const mine = (body?.results ?? [])
      .map(toSpace)
      .find((s) => s.type === 'personal' && (keys.includes(s.key) || s.authorId === accountId));
    return mine ? { ...mine, mine: true } : null;
  } catch {
    return null;
  }
}

/**
 * Spaces the user can publish into: site spaces (global, then collaboration / knowledge base),
 * sorted by name and paginated up to MAX_SPACES, plus the caller's OWN personal space (other people's
 * personal spaces are never offered). Each is annotated with `canCreatePage` (true / false / null =
 * not checked: only the first MAX_PERMISSION_PROBES are probed). Also returns the site base URL and
 * whether the list was truncated.
 */
export async function listSpaces({ probe = true } = {}) {
  const [global, accountId] = await Promise.all([fetchSpacesOfType('global', MAX_SPACES), currentAccountId()]);
  let truncated = global.truncated;
  const raw = [...global.results];
  // Newer space types; an older site may reject the enum value, so failures here are ignored.
  for (const type of ['collaboration', 'knowledge_base']) {
    if (raw.length >= MAX_SPACES) break;
    try {
      const more = await fetchSpacesOfType(type, MAX_SPACES - raw.length);
      raw.push(...more.results);
      truncated = truncated || more.truncated;
    } catch {
      /* not supported on this site */
    }
  }
  const seen = new Set();
  const spaces = raw
    .map(toSpace)
    .filter((s) => s.id && s.key && s.type !== 'system' && s.type !== 'personal' && !seen.has(s.id) && seen.add(s.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const mine = await findMyPersonalSpace(accountId);
  if (mine && !seen.has(mine.id)) spaces.push(mine);
  if (probe) {
    // Always probe the personal space, then site spaces in name order up to the probe budget.
    const order = [...(mine ? [spaces.length - 1] : []), ...spaces.map((_, i) => i).filter((i) => !(mine && i === spaces.length - 1))];
    const toProbe = order.slice(0, MAX_PERMISSION_PROBES);
    const flags = await mapLimit(toProbe, 6, (i) => probeCreate(spaces[i]));
    spaces.forEach((s) => (s.canCreatePage = null));
    toProbe.forEach((i, j) => (spaces[i].canCreatePage = flags[j]));
  }
  return { spaces, base: global.base, truncated, accountId };
}

/** Resolves the space to publish into. A space key is required: Ghostline never picks one for you. */
export async function resolveSpace(spaceKey) {
  const key = String(spaceKey ?? '').trim();
  if (!key) {
    throw new ConfluenceError(
      'Choose the Confluence space to publish into. Everyone who can view that space will see the ticket summaries and assignee names in the report.',
      400,
    );
  }
  if (!SPACE_KEY_RE.test(key)) throw new ConfluenceError('That is not a valid Confluence space key.', 400);
  const params = new URLSearchParams({ keys: key, limit: '1' });
  const body = await confluence(route`/wiki/api/v2/spaces?${params}`, 'find the space');
  const found = (body?.results ?? [])[0];
  if (!found) throw new ConfluenceError(`Confluence space ${key} was not found, or you do not have access to it.`, 404);
  const space = toSpace(found);
  if ((await probeCreate(space)) === false) {
    throw new ConfluenceError(`You do not have permission to create pages in the Confluence space ${space.key}.`, 403);
  }
  return { space, base: body?._links?.base ?? '' };
}

export async function findPageByTitle(spaceId, title) {
  const params = new URLSearchParams({ 'space-id': String(spaceId), title, status: 'current', limit: '5' });
  const body = await confluence(route`/wiki/api/v2/pages?${params}`, 'look up the existing report');
  return (body?.results ?? []).find((p) => p.title === title) ?? null;
}

/** Builds the absolute page URL from a v2 page response (and a site base fallback). */
export function pageUrl(page, base) {
  const webui = page?._links?.webui;
  const b = (page?._links?.base || base || '').replace(/\/+$/, '');
  if (!webui) return b ? `${b}/pages/viewpage.action?pageId=${encodeURIComponent(page?.id ?? '')}` : null;
  if (/^https?:\/\//.test(webui)) return webui;
  return b ? `${b}${webui.startsWith('/') ? '' : '/'}${webui}` : webui;
}

async function projectName(projectKey) {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
    return res.ok ? (await res.json())?.name ?? null : null;
  } catch {
    return null;
  }
}

/**
 * Publishes (creates or updates in place) today's Fix Quality Report for a project.
 * @param {{projectKey:string, spaceKey?:string, parentId?:string, now?:Date}} input
 * @returns {Promise<{url:string|null, pageId:string, title:string, spaceKey:string, spaceName:string, created:boolean, version:number}>}
 */
export async function publishReport({ projectKey, spaceKey, parentId, now } = {}) {
  const key = await assertProjectAccess(projectKey);
  if (parentId != null && parentId !== '' && !PAGE_ID_RE.test(String(parentId))) {
    throw new ConfluenceError('parentId must be a numeric Confluence page id.', 400);
  }
  const { run, items, summary } = await buildAuditReport(key);
  if (!run) throw new ConfluenceError(`No audit has been run for ${key} yet. Run an audit first, then publish the report.`, 404);

  const { space, base } = await resolveSpace(spaceKey || null);
  const name = await projectName(key);
  const generatedAt = now ?? new Date();
  const title = buildReportTitle(key, generatedAt);
  const value = buildReportStorage(run, items, summary, { site: siteRoot(base), projectKey: key, projectName: name, generatedAt });
  const body = { representation: 'storage', value };

  const existing = await findPageByTitle(space.id, title);
  let page;
  if (existing) {
    const current = Number(existing.version?.number) || 1;
    page = await confluence(route`/wiki/api/v2/pages/${String(existing.id)}`, 'update the report page', {
      method: 'PUT',
      body: JSON.stringify({
        id: String(existing.id),
        status: 'current',
        title,
        body,
        version: { number: current + 1, message: `Ghostline audit run ${run.id}` },
      }),
    });
  } else {
    page = await confluence(route`/wiki/api/v2/pages`, 'create the report page', {
      method: 'POST',
      body: JSON.stringify({ spaceId: space.id, status: 'current', title, ...(parentId ? { parentId: String(parentId) } : {}), body }),
    });
  }
  return {
    url: pageUrl(page, base),
    pageId: String(page?.id ?? existing?.id ?? ''),
    title,
    spaceKey: space.key,
    spaceName: space.name,
    created: !existing,
    version: Number(page?.version?.number) || (existing ? (Number(existing.version?.number) || 1) + 1 : 1),
  };
}
