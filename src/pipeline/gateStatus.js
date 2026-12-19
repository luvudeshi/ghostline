// Is the Ghostline Done gate really in force for a project?
//
// The panel must only say "Done is blocked" where Jira will actually block it: the workflow validator
// has to be on a published workflow the project uses, and the admin setting must enforce the project.
//
//   gateOn(projectKey, { issueTypeId? }) -> true | false | null
//     true   the validator is on the workflow this project (or this issue type) uses
//     false  Jira will not stop Done here
//     null   unknown (a lookup failed or the project's workflows could not be read): callers keep
//            their existing wording
//
// Never throws. Answers are cached per project in KVS `gate:<KEY>` (calls during a running lookup share
// it in memory): 5 minutes for a known answer, 1 minute for an unknown one. A slow lookup gives up after
// GATE_LOOKUP_TIMEOUT_MS so the panel never waits on Jira's workflow APIs. A caller that has just
// changed a workflow (or offers a "Re-check" button) passes { fresh: true } to skip both caches.
//
// How it decides
//   1. Admin setting: a project outside the enforced list is never blocked (src/settings.js).
//   2. /rest/api/3/workflow/rule/config?types=validator lists the workflows that carry OUR rule
//      (Jira only returns the calling app's rules). None published anywhere -> false for every project.
//   3. Company-managed: /rest/api/3/workflowscheme/project?projectId= gives the scheme (default
//      workflow + per-issue-type workflows); matched by workflow name against step 2.
//   4. Team-managed (that endpoint ignores them) or no scheme: POST /rest/api/3/workflows by project
//      and issue type; matched the same way. Unreadable -> null.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { summarizeValidatorRules } from '../resolvers/admin.js';
import { getSettings, isEnforcedFor } from '../settings.js';

/** How long a known answer (the project's workflows were read) is reused. */
export const GATE_CACHE_MS = 5 * 60 * 1000;
/** How long an unknown answer is reused before the lookup is tried again. */
export const GATE_UNKNOWN_CACHE_MS = 60 * 1000;
/** A lookup slower than this answers null for now (it keeps running and fills the cache if it can). */
export const GATE_LOOKUP_TIMEOUT_MS = 4000;

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const RULE_PAGES_MAX = 5;
/** Bulk workflow reads are capped so a project with very many issue types stays one small request. */
const MAX_ISSUE_TYPES = 50;
/** summarizeValidatorRules' placeholder for a workflow Jira returned without a name. */
const UNNAMED = 'Unnamed workflow';
const JSON_GET = { headers: { Accept: 'application/json' } };

export const gateCacheKey = (projectKey) => `gate:${projectKey}`;

/** projectKey -> { at, promise }: the lookup running for a project in this function instance. */
const memo = new Map();

/** Forget the in-memory answers (tests; KVS entries expire on their own). */
export function resetGateMemo() {
  memo.clear();
}

async function getJson(path) {
  const res = await api.asApp().requestJira(path, JSON_GET);
  if (!res?.ok) throw new Error(`HTTP ${res?.status ?? 'error'}`);
  return res.json();
}

/**
 * Names of the published workflows that carry the Ghostline validator.
 * @returns {Promise<{names:Set<string>, unnamed:boolean}>} unnamed: a rule sits on a workflow Jira did not name
 */
export async function workflowsWithGate() {
  const pages = [];
  let startAt = 0;
  for (let page = 0; page < RULE_PAGES_MAX; page++) {
    const params = new URLSearchParams({ types: 'validator', expand: 'transition', maxResults: '50', startAt: String(startAt) });
    const body = await getJson(route`/rest/api/3/workflow/rule/config?${params}`);
    // A rule an admin switched off does not block anything.
    pages.push({
      ...body,
      values: (body?.values ?? []).map((wf) => ({ ...wf, validators: (wf?.validators ?? []).filter((v) => v?.configuration?.disabled !== true) })),
    });
    const n = body?.values?.length ?? 0;
    if (body?.isLast !== false || n === 0) break;
    startAt += n;
  }
  const published = summarizeValidatorRules(pages).workflows.filter((w) => !w.draft);
  return {
    names: new Set(published.map((w) => w.name).filter((n) => n && n !== UNNAMED)),
    unnamed: published.some((w) => !w.name || w.name === UNNAMED),
  };
}

/** `{ id, issueTypeIds }` of a project, read as the app. */
async function readProject(projectKey) {
  const p = await getJson(route`/rest/api/3/project/${projectKey}`);
  return { id: p?.id != null ? String(p.id) : null, issueTypeIds: (p?.issueTypes ?? []).map((t) => String(t?.id ?? '')).filter(Boolean) };
}

/**
 * Pure: the workflows a company-managed project uses, from the workflowscheme/project response.
 * @returns {{ fallback: string|null, byType: Record<string,string> } | null} null when the response
 *   names no scheme for the project (team-managed projects are left out of it)
 */
export function schemeWorkflows(body, projectId) {
  const id = String(projectId ?? '');
  for (const v of body?.values ?? []) {
    const ids = (v?.projectIds ?? []).map(String);
    if (ids.length && !ids.includes(id)) continue;
    const s = v?.workflowScheme;
    if (!s || typeof s !== 'object') continue;
    const byType = {};
    for (const [typeId, name] of Object.entries(s.issueTypeMappings ?? {})) if (name) byType[String(typeId)] = String(name);
    const fallback = s.defaultWorkflow ? String(s.defaultWorkflow) : null;
    if (fallback || Object.keys(byType).length) return { fallback, byType };
  }
  return null;
}

/**
 * Pure: the workflows a project uses, from the bulk workflow read (POST /rest/api/3/workflows).
 * `usages` (when Jira returns them) say which issue types each workflow serves in this project.
 * @returns {{ fallback: null, byType: Record<string,string>, names: string[] } | null}
 */
export function bulkWorkflows(body, projectId) {
  const id = String(projectId ?? '');
  const names = [];
  const byType = {};
  for (const wf of body?.workflows ?? []) {
    const name = typeof wf?.name === 'string' && wf.name ? wf.name : null;
    if (!name) continue;
    names.push(name);
    for (const u of wf?.usages ?? []) {
      const pid = u?.project?.id ?? u?.projectId;
      if (pid != null && String(pid) !== id) continue;
      for (const t of u?.issueTypes ?? u?.issueTypeIds ?? []) byType[String(t?.id ?? t)] = name;
    }
  }
  return names.length ? { fallback: null, byType, names } : null;
}

/**
 * Pure: turn "which workflows does the project use" + "which workflows carry the rule" into the
 * cached answer `{ any, byType }`: `any` for the project as a whole, `byType[issueTypeId]` where the
 * workflow of that issue type is known.
 */
export function decideGate(used, gated, issueTypeIds = []) {
  if (!used) return { any: null, byType: {} };
  const has = (name) => Boolean(name) && gated.has(name);
  const byType = {};
  for (const [typeId, name] of Object.entries(used.byType ?? {})) byType[typeId] = has(name);
  // The scheme's default workflow serves every issue type the scheme does not map.
  const unmapped = issueTypeIds.filter((t) => !(t in byType));
  if (used.fallback) for (const t of unmapped) byType[t] = has(used.fallback);
  const names = new Set([...(used.names ?? []), ...Object.values(used.byType ?? {})]);
  // Without the project's issue types we cannot tell whether the default workflow is in use: count it.
  if (used.fallback && (unmapped.length || !issueTypeIds.length)) names.add(used.fallback);
  return { any: [...names].some(has), byType };
}

/** The uncached lookup. Throws on any failure (the caller turns that into "unknown"). */
async function lookupGate(projectKey) {
  const gated = await workflowsWithGate();
  // No published workflow on the site carries the rule: nothing can block Done anywhere.
  if (!gated.names.size && !gated.unnamed) return { any: false, byType: {} };
  const project = await readProject(projectKey);
  if (!project.id) return { any: null, byType: {} };

  let used = null;
  try {
    const params = new URLSearchParams({ projectId: project.id });
    used = schemeWorkflows(await getJson(route`/rest/api/3/workflowscheme/project?${params}`), project.id);
  } catch (err) {
    console.warn(`[ghostline] gate: workflow scheme of ${projectKey} unreadable: ${err?.message || err}`);
  }
  if (!used && project.issueTypeIds.length) {
    const res = await api.asApp().requestJira(route`/rest/api/3/workflows?expand=${'workflows.usages'}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectAndIssueTypes: project.issueTypeIds.slice(0, MAX_ISSUE_TYPES).map((issueTypeId) => ({ projectId: project.id, issueTypeId })),
      }),
    });
    if (!res?.ok) throw new Error(`workflows HTTP ${res?.status ?? 'error'}`);
    used = bulkWorkflows(await res.json(), project.id);
  }
  const decided = decideGate(used, gated.names, project.issueTypeIds);
  // A rule on a workflow Jira did not name might be this project's: "not found" is then not a "no".
  if (gated.unnamed) {
    if (decided.any === false) decided.any = null;
    for (const t of Object.keys(decided.byType)) if (decided.byType[t] === false) delete decided.byType[t];
  }
  return decided;
}

const fresh = (entry, now) => {
  const at = Date.parse(entry?.at ?? '');
  if (!Number.isFinite(at)) return false;
  return now - at < (entry.any === null ? GATE_UNKNOWN_CACHE_MS : GATE_CACHE_MS);
};

const validEntry = (v) => Boolean(v) && typeof v === 'object' && [true, false, null].includes(v.any);

/**
 * Cached `{ any, byType, at }` for a project; resolves to an unknown answer on any failure.
 * `skipCache` looks the answer up again and stores it, whatever KVS holds.
 */
async function cachedGate(projectKey, now, skipCache = false) {
  if (!skipCache) {
    try {
      const stored = await kvs.get(gateCacheKey(projectKey));
      if (validEntry(stored) && fresh(stored, now)) return stored;
    } catch (err) {
      console.warn(`[ghostline] gate: cache read for ${projectKey} failed: ${err?.message || err}`);
    }
  }
  let entry;
  try {
    entry = { ...(await lookupGate(projectKey)), at: new Date(now).toISOString() };
  } catch (err) {
    console.warn(`[ghostline] gate: status of ${projectKey} unknown: ${err?.message || err}`);
    entry = { any: null, byType: {}, at: new Date(now).toISOString() };
  }
  try {
    await kvs.set(gateCacheKey(projectKey), entry);
  } catch (err) {
    console.warn(`[ghostline] gate: cache write for ${projectKey} failed: ${err?.message || err}`);
  }
  return entry;
}

/**
 * Whether the Done gate is in force for `projectKey` (see the header of this file).
 * @param {string} projectKey
 * @param {{ issueTypeId?: string|number|null, fresh?: boolean, now?: number, timeoutMs?: number }} [opts]
 *   issueTypeId: answer for the workflow of that issue type when it is known (a project can gate one
 *   issue type's workflow and not another's); otherwise the answer is for the project as a whole.
 *   fresh: skip the cached answer and ask Jira again (right after a workflow change, or for a
 *   "Re-check" button); the new answer replaces the cached one.
 * @returns {Promise<true|false|null>}
 */
export async function gateOn(projectKey, { issueTypeId = null, fresh: skipCache = false, now = Date.now(), timeoutMs = GATE_LOOKUP_TIMEOUT_MS } = {}) {
  try {
    const key = String(projectKey ?? '').trim().toUpperCase();
    if (!PROJECT_KEY_RE.test(key)) return null;
    // Settings fall back to their defaults (enforce every project) when unreadable.
    const settings = await getSettings().catch(() => null);
    if (settings && !isEnforcedFor(settings, key)) return false;

    let held = skipCache ? null : memo.get(key);
    if (!held || !(now - held.at < GATE_UNKNOWN_CACHE_MS)) {
      const next = { at: now, promise: cachedGate(key, now, skipCache) };
      held = next;
      memo.set(key, next);
      // The memo only joins calls to a lookup that is still running; the answer itself lives in KVS,
      // so clearing `gate:<KEY>` (Get started turning the gate on, Check again) takes effect at once.
      next.promise.finally(() => {
        if (memo.get(key) === next) memo.delete(key);
      }).catch(() => {});
    }
    let timer;
    const entry = await Promise.race([
      held.promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (!validEntry(entry)) return null;
    const typeId = issueTypeId == null ? '' : String(issueTypeId);
    if (typeId && typeof entry.byType?.[typeId] === 'boolean') return entry.byType[typeId];
    return entry.any;
  } catch (err) {
    console.warn(`[ghostline] gate: gateOn(${projectKey}) failed: ${err?.message || err}`);
    return null;
  }
}
