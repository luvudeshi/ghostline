// Repair history for a spot that came back, and the root-cause work item (#157).
//
// A work item whose before photo matches earlier work items closed as fixed carries their keys in
// `state.recurrenceOf`. Those earlier items can repeat still earlier ones. This file reads that chain for
// the issue panel:
//
//   getRepairHistory   every earlier visit to the spot, oldest first: who closed it, what the technician
//                      said they did, and how many days the repair held; plus the root-cause work item
//                      when one is linked, and whether this user may open one
//   openRootCause      creates one work item in the same project that links every visit and lists the
//                      history, so the next repair looks for the cause
//
// Rules:
//   - Every earlier work item is read as the user. One the user can't browse is counted, never shown.
//   - Jira is the only store: the root-cause item is found through the work item's links and its
//     `ghostline-root-cause` label. Nothing about it is kept in KVS beyond a lock that is removed when
//     the create finishes.
//   - The root-cause item also gets `ghostline-exempt`: it has no photo, so the Done gate must not ask
//     an investigation item for one.
// Registered on the panel resolver from src/index.js (like panelSample.js).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { addLabels, getIssue, getIssueAsUser, getState as readState, linkIssues } from '../pipeline/jira.js';
import { siteBaseUrl } from '../pipeline/historyComment.js';
import { pickResolutionComment } from '../jobs/verify.js';
import { cleanUserText } from '../rovo/untrusted.js';
import { STATUS } from '../contracts.js';
import { EXEMPT_LABEL, errorText, pickIssueType, readJson } from './sampleData.js';
import { definePanelResolver, issueKeyFromContext, recurrenceKeys, userHasPermissions, UserError } from './panel.js';

export const ROOT_CAUSE_LABEL = 'ghostline-root-cause';
/** Earlier visits the panel lists. */
export const MAX_VISITS = 6;
/** Earlier work items read while walking the chain (visible or not). */
export const MAX_LOOKUPS = 12;
/** How far back the chain is followed: the earlier items, their earlier items, and one more step. */
export const MAX_DEPTH = 3;
/** Linked work items looked at to find the root-cause item. */
export const MAX_LINKS = 25;
export const CLAIM_MAX = 200;
/** A create that has not finished after this long is treated as abandoned. */
export const CREATE_LOCK_MS = 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
const VISIT_FIELDS = ['summary', 'assignee', 'resolutiondate', 'statuscategorychangedate', 'status', 'created', 'comment'];
const CURRENT_FIELDS = ['summary', 'created', 'project', 'issuetype', 'issuelinks', 'labels'];
const ROOT_FIELDS = ['summary', 'status', 'labels', 'created'];
const errMsg = (e) => (e?.message ? String(e.message) : String(e));
const time = (v) => {
  const t = Date.parse(v ?? '');
  return Number.isFinite(t) ? t : null;
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

/** Whole days a repair held: from the day it was closed as fixed to the next report. null when unknown. */
export function heldDays(resolvedAt, nextReportedAt) {
  const from = time(resolvedAt);
  const to = time(nextReportedAt);
  if (from == null || to == null || to < from) return null;
  return Math.floor((to - from) / DAY_MS);
}

/**
 * Visits oldest first (by the day they were closed, else reported), each with `heldDays`: the days until
 * the next visit was reported, or until `currentReportedAt` for the latest one.
 */
export function orderVisits(visits, currentReportedAt = null) {
  const at = (v) => time(v.resolvedAt) ?? time(v.reportedAt) ?? Infinity;
  const sorted = [...(visits || [])].sort((a, b) => at(a) - at(b) || String(a.issueKey).localeCompare(String(b.issueKey), undefined, { numeric: true }));
  return sorted.map((v, i) => ({ ...v, heldDays: heldDays(v.resolvedAt, sorted[i + 1]?.reportedAt ?? currentReportedAt) }));
}

/** Days from the first report of the spot to this work item's report, or null. */
export function spanDays(visits, currentReportedAt) {
  const first = Math.min(...(visits || []).map((v) => time(v.reportedAt) ?? Infinity));
  const now = time(currentReportedAt);
  if (!Number.isFinite(first) || now == null || now < first) return null;
  return Math.floor((now - first) / DAY_MS);
}

/**
 * Work type for the root-cause item: Problem when the project has one (Jira Service Management), else
 * the work type of the work item itself, else Task / Bug / Story / any standard type.
 */
export function pickRootCauseType(types = [], currentTypeId = null) {
  const usable = (types || []).filter((t) => t && t.id && !t.subtask && (t.hierarchyLevel ?? 0) === 0);
  return (
    usable.find((t) => String(t.name).toLowerCase() === 'problem') ||
    usable.find((t) => currentTypeId != null && String(t.id) === String(currentTypeId)) ||
    pickIssueType(usable)
  );
}

/** "Repeat failure: <summary>", one clean line, inside Jira's 255 character limit. */
export function rootCauseSummary(summary) {
  const clean = cleanUserText(summary, 200);
  return clean ? `Repeat failure: ${clean}` : 'Repeat failure at a spot that keeps coming back';
}

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });
const cell = (type, ...content) => ({ type, content: [para(...content)] });
const day = (iso) => {
  const t = time(iso);
  return t == null ? null : new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
};
/** "6 days", "1 day", "under a day". */
export function heldText(days) {
  if (days == null) return null;
  if (days === 0) return 'under a day';
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/**
 * The root-cause item's description: what Ghostline saw, then one table row per visit (oldest first)
 * and one for the work item that was just reported. Keys are smart links when the site URL is known.
 */
export function rootCauseDescription({ visits = [], current, base = null }) {
  const site = typeof base === 'string' && /^https:\/\//.test(base) ? base.replace(/\/+$/, '') : null;
  const ref = (k) => (site ? { type: 'inlineCard', attrs: { url: `${site}/browse/${encodeURIComponent(k)}` } } : text(k, [{ type: 'strong' }]));
  const plain = (t) => text(t || '–');
  const header = ['Visit', 'Work item', 'Closed as fixed', 'Repair held', 'What the technician wrote'].map((h) => cell('tableHeader', text(h, [{ type: 'strong' }])));
  const rows = visits.map((v, i) => ({
    type: 'tableRow',
    content: [
      cell('tableCell', plain(String(i + 1))),
      cell('tableCell', ref(v.issueKey)),
      cell('tableCell', plain(day(v.resolvedAt))),
      cell('tableCell', plain(heldText(v.heldDays))),
      cell('tableCell', plain(v.claim)),
    ],
  }));
  rows.push({
    type: 'tableRow',
    content: [
      cell('tableCell', plain(String(visits.length + 1))),
      cell('tableCell', ref(current.issueKey)),
      cell('tableCell', plain(day(current.reportedAt) ? `Reported ${day(current.reportedAt)}` : 'Reported again')),
      cell('tableCell', plain(null)),
      cell('tableCell', plain(null)),
    ],
  });
  const n = visits.length;
  return {
    type: 'doc',
    version: 1,
    content: [
      para(
        text(
          n === 1
            ? 'Ghostline matched the photos on these work items to the same spot. The first was closed as fixed, and the problem was reported again.'
            : `Ghostline matched the photos on these work items to the same spot. ${n} of them were closed as fixed, and the problem was reported again each time.`,
        ),
      ),
      { type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [{ type: 'tableRow', content: header }, ...rows] },
      para(text('Find what keeps causing it before the latest work item is closed. Opened from the Ghostline panel.')),
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Reading the chain
// ---------------------------------------------------------------------------------------------

/** The work item as the user with the fields a visit needs, or null when they can't browse it. */
async function issueAsUser(issueKey, fields) {
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${fields.join(',')}`, { headers: { Accept: 'application/json' } });
  } catch (err) {
    if (err && (err.name === 'NeedsAuthenticationError' || /auth/i.test(String(err.message)))) return null;
    throw err;
  }
  if (!res.ok) return null;
  return res.json();
}

/** One earlier work item: `{ visit, earlierKeys }`, or `{ hidden: true, earlierKeys }` when the user can't browse it. */
async function readVisit(issueKey) {
  const [issue, state] = await Promise.all([issueAsUser(issueKey, VISIT_FIELDS).catch(() => null), readState(issueKey).catch(() => null)]);
  const earlierKeys = recurrenceKeys(state);
  if (!issue) return { hidden: true, earlierKeys };
  const f = issue.fields ?? {};
  const done = f.status?.statusCategory?.key === 'done';
  // What the technician wrote: the comment Ghostline checked the photo against, else the comment it
  // would pick now. Both only ever hold comments everyone who can see the work item can read.
  const claim = cleanUserText(state?.verdict?.resolutionComment || pickResolutionComment(issue) || '', CLAIM_MAX);
  return {
    earlierKeys,
    visit: {
      issueKey,
      summary: cleanUserText(f.summary, 200),
      reportedAt: f.created ?? null,
      resolvedAt: f.resolutiondate ?? (done ? f.statuscategorychangedate ?? null : null),
      assignee: f.assignee?.displayName ? cleanUserText(f.assignee.displayName, 80) : null,
      verdictStatus: state?.status && state.status !== STATUS.NONE ? state.status : null,
      claim: claim || null,
    },
  };
}

/** Breadth-first over `recurrenceOf`: this item's earlier fixes, then theirs. Bounded on every side. */
async function walkChain(issueKey, state) {
  const seen = new Set([issueKey.toUpperCase()]);
  const visits = [];
  let hiddenCount = 0;
  let lookups = 0;
  let truncated = false;
  let frontier = recurrenceKeys(state);
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const fresh = [...new Set(frontier)].filter((k) => !seen.has(k));
    const batch = fresh.slice(0, MAX_LOOKUPS - lookups);
    if (batch.length < fresh.length) truncated = true;
    for (const k of batch) seen.add(k);
    lookups += batch.length;
    const results = await Promise.all(batch.map((k) => readVisit(k).catch(() => ({ hidden: true, earlierKeys: [] }))));
    frontier = [];
    for (const r of results) {
      if (r.hidden) hiddenCount++;
      else visits.push(r.visit);
      frontier.push(...r.earlierKeys);
    }
    if (depth === MAX_DEPTH - 1 && frontier.some((k) => !seen.has(k))) truncated = true;
  }
  return { visits, hiddenCount, truncated };
}

/** Keys of the work items linked to this one, in link order. */
export function linkedKeys(issue) {
  const out = [];
  for (const l of issue?.fields?.issuelinks ?? []) {
    const k = l?.outwardIssue?.key ?? l?.inwardIssue?.key;
    if (k && !out.includes(String(k))) out.push(String(k));
  }
  return out;
}

/**
 * The root-cause item linked to this work item: `{ issueKey, summary, statusName, done }`, `{ hidden: true }`
 * when one exists that this user can't browse, or null. Read from the links (not from search, which can
 * miss a work item created seconds ago).
 */
async function findRootCause(current) {
  const keys = linkedKeys(current).slice(0, MAX_LINKS);
  if (!keys.length) return null;
  const linked = await Promise.all(keys.map((k) => getIssue(k, ROOT_FIELDS).catch(() => null)));
  const roots = linked
    .filter((i) => i?.key && (i.fields?.labels ?? []).includes(ROOT_CAUSE_LABEL))
    .sort((a, b) => (time(a.fields?.created) ?? 0) - (time(b.fields?.created) ?? 0));
  if (!roots.length) return null;
  for (const r of roots) {
    if (await getIssueAsUser(r.key).catch(() => null)) {
      return {
        issueKey: r.key,
        summary: cleanUserText(r.fields?.summary, 200),
        statusName: r.fields?.status?.name ? cleanUserText(r.fields.status.name, 40) : null,
        done: r.fields?.status?.statusCategory?.key === 'done',
      };
    }
  }
  return { hidden: true };
}

/** Everything both resolvers need, read once. */
async function loadHistory(issueKey) {
  const state = await readState(issueKey);
  if (!recurrenceKeys(state).length) return { state, current: null, visits: [], hiddenCount: 0, truncated: false, rootCause: null };
  const [current, chain] = await Promise.all([getIssue(issueKey, CURRENT_FIELDS), walkChain(issueKey, state)]);
  const reportedAt = current?.fields?.created ?? null;
  const ordered = orderVisits(chain.visits, reportedAt);
  const truncated = chain.truncated || ordered.length > MAX_VISITS;
  // The latest visits matter most: they say what was tried last.
  const visits = ordered.slice(-MAX_VISITS);
  const rootCause = current ? await findRootCause(current) : null;
  return { state, current, visits, hiddenCount: chain.hiddenCount, truncated, rootCause };
}

/**
 * – -> { visits: [{ issueKey, summary, reportedAt, resolvedAt, assignee, verdictStatus, claim, heldDays }],
 *        hiddenCount, truncated, current: { issueKey, reportedAt }, spanDays,
 *        rootCause: { issueKey, summary, statusName, done } | { hidden: true } | null, canEscalate }
 * `visits` is empty for a work item that repeats nothing (and the panel shows nothing).
 */
export async function handleGetRepairHistory(req) {
  const issueKey = issueKeyFromContext(req);
  const h = await loadHistory(issueKey);
  const reportedAt = h.current?.fields?.created ?? null;
  const projectKey = h.current?.fields?.project?.key ?? null;
  const canEscalate = Boolean(h.visits.length && !h.rootCause && projectKey) && (await userHasPermissions({ projectKey }, ['CREATE_ISSUES']).catch(() => false));
  return {
    visits: h.visits,
    hiddenCount: h.hiddenCount,
    truncated: h.truncated,
    current: { issueKey, reportedAt },
    spanDays: spanDays(h.visits, reportedAt),
    rootCause: h.rootCause,
    canEscalate,
  };
}

// ---------------------------------------------------------------------------------------------
// Opening the root-cause work item
// ---------------------------------------------------------------------------------------------

const lockKey = (issueKey) => `lock:rootcause:${issueKey.toUpperCase()}`;

/** One create per work item at a time. The lock is removed when the create finishes (see `finally`). */
async function takeLock(issueKey) {
  const key = lockKey(issueKey);
  const held = await kvs.get(key).catch(() => null);
  if (held && Date.now() - (time(held.at) ?? 0) < CREATE_LOCK_MS) return false;
  if (held) await kvs.delete(key).catch(() => {});
  try {
    await kvs.set(key, { at: new Date().toISOString() }, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch {
    return false;
  }
}

async function workTypes(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=${'50'}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new UserError(`Could not read the work types of ${projectKey}: ${await errorText(res)}`);
  const body = (await readJson(res)) ?? {};
  return body.issueTypes ?? body.values ?? [];
}

async function createAsUser(fields) {
  return api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
}

/**
 * – -> { issueKey, created, issueType?, linked?, warnings? } | { hidden: true, created: false }
 * Creates the root-cause work item as the user, or returns the one already linked. Refused when no
 * earlier visit is visible to this user (there is no history to hand over) and when they can't create
 * work items in the project.
 */
export async function handleOpenRootCause(req) {
  const issueKey = issueKeyFromContext(req);
  const h = await loadHistory(issueKey);
  if (!h.current || !h.visits.length) throw new UserError('No earlier repair of this spot is recorded on this work item.');
  if (h.rootCause) return h.rootCause.hidden ? { hidden: true, created: false } : { issueKey: h.rootCause.issueKey, created: false };
  const projectKey = h.current.fields?.project?.key;
  if (!projectKey || !(await userHasPermissions({ projectKey }, ['CREATE_ISSUES']))) {
    throw new UserError(`You don't have permission to create work items in ${projectKey || 'this project'}.`);
  }
  if (!(await takeLock(issueKey))) throw new UserError('A root-cause work item is already being opened for this spot. Try again in a moment.');
  try {
    const type = pickRootCauseType(await workTypes(projectKey), h.current.fields?.issuetype?.id ?? null);
    if (!type) throw new UserError(`${projectKey} has no standard work type to open a root-cause work item with.`);
    const current = { issueKey, reportedAt: h.current.fields?.created ?? null };
    const labels = [ROOT_CAUSE_LABEL, EXEMPT_LABEL];
    const fields = {
      project: { key: projectKey },
      issuetype: { id: type.id },
      summary: rootCauseSummary(h.current.fields?.summary),
      description: rootCauseDescription({ visits: h.visits, current, base: await siteBaseUrl(h.current) }),
    };
    const warnings = [];
    let res = await createAsUser({ ...fields, labels });
    let labelled = res.ok;
    if (!res.ok && res.status === 400) {
      const msg = await errorText(res);
      // Labels are not on this project's create screen: create without, then label as the app.
      if (!/label/i.test(msg)) throw new UserError(`Jira did not create the work item: ${msg}`);
      res = await createAsUser(fields);
    }
    if (!res.ok) throw new UserError(`Jira did not create the work item: ${await errorText(res)}`);
    const created = (await readJson(res)) ?? {};
    if (!created.key) throw new Error('Jira created the work item but returned no key.');
    if (!labelled) {
      try {
        await addLabels(created.key, labels);
        labelled = true;
      } catch (e) {
        warnings.push('labels');
        console.warn(`[ghostline] root cause ${created.key}: labels not set: ${errMsg(e)}`);
      }
    }
    // This work item first: its link is what a second click (or another tab) finds.
    let linked = 0;
    for (const key of [issueKey, ...h.visits.map((v) => v.issueKey).reverse()]) {
      try {
        await linkIssues(created.key, key, 'Relates');
        linked++;
      } catch (e) {
        if (!warnings.includes('links')) warnings.push('links');
        console.warn(`[ghostline] root cause ${created.key}: link to ${key} failed: ${errMsg(e)}`);
      }
    }
    return { issueKey: created.key, created: true, issueType: type.name, linked, ...(warnings.length ? { warnings } : {}) };
  } finally {
    await kvs.delete(lockKey(issueKey)).catch(() => {});
  }
}

definePanelResolver('getRepairHistory', handleGetRepairHistory);
definePanelResolver('openRootCause', handleOpenRootCause);
