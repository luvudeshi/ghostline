// Repair history for a spot that came back (#157).
//
// A work item whose before photo matches earlier work items closed as fixed carries their keys in
// `state.recurrenceOf`. Those earlier items can repeat still earlier ones. This file reads that chain for
// the issue panel:
//
//   getRepairHistory   every earlier visit to the spot, oldest first: who closed it, what the technician
//                      said they did, and how many days the repair held
//
// Rules:
//   - Read-only: nothing is written to Jira or to storage.
//   - Every earlier work item is read as the user. One the user can't browse is counted, never shown:
//     its key is not returned, and the walk does not go on through it.
//   - What the technician wrote is user text: it is returned through quoteUserText (src/rovo/untrusted.js).
//   - When a visit is hidden, the days are not given: a hidden visit can't be placed in the order, so how
//     long each repair held (`heldDays`) and the days since the first report (`spanDays`) are null.
// Registered on the panel resolver from src/index.js (like panelSample.js).
import api, { route } from '@forge/api';
import { getIssue, getState as readState } from '../pipeline/jira.js';
import { pickResolutionComment } from '../jobs/verify.js';
import { cleanUserText, quoteUserText } from '../rovo/untrusted.js';
import { STATUS } from '../contracts.js';
import { definePanelResolver, issueKeyFromContext, recurrenceKeys } from './panel.js';

/** Earlier visits the panel lists. */
export const MAX_VISITS = 6;
/** Earlier work items read while walking the chain (visible or not). */
export const MAX_LOOKUPS = 12;
/** How far back the chain is followed: the earlier items, their earlier items, and one more step. */
export const MAX_DEPTH = 3;
export const CLAIM_MAX = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
const VISIT_FIELDS = ['summary', 'assignee', 'resolutiondate', 'statuscategorychangedate', 'status', 'created', 'comment'];
const CURRENT_FIELDS = ['created'];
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
 * What the technician wrote, as one quoted line (`"Fitted a clamp."`), or null when they wrote nothing.
 * User text: cleaned and quoted by the same guard the Rovo results use, cut to CLAIM_MAX characters.
 */
export function quotedClaim(raw) {
  return cleanUserText(raw, CLAIM_MAX) ? quoteUserText(raw, CLAIM_MAX) : null;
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

/** One earlier work item: `{ visit, earlierKeys }`, or `{ hidden: true, earlierKeys: [] }` when the user can't browse it. */
async function readVisit(issueKey) {
  const issue = await issueAsUser(issueKey, VISIT_FIELDS).catch(() => null);
  // Not theirs to see: counted, not described. Its own earlier items are not looked up either, so
  // nothing is learned through a work item the user can't open.
  if (!issue) return { hidden: true, earlierKeys: [] };
  const state = await readState(issueKey).catch(() => null);
  const f = issue.fields ?? {};
  const done = f.status?.statusCategory?.key === 'done';
  return {
    earlierKeys: recurrenceKeys(state),
    visit: {
      issueKey,
      summary: cleanUserText(f.summary, 200),
      reportedAt: f.created ?? null,
      resolvedAt: f.resolutiondate ?? (done ? f.statuscategorychangedate ?? null : null),
      assignee: f.assignee?.displayName ? cleanUserText(f.assignee.displayName, 80) : null,
      verdictStatus: state?.status && state.status !== STATUS.NONE ? state.status : null,
      // The comment Ghostline checked the photo against, else the comment it would pick now (read as
      // the user above, so only comments this user can read).
      claim: quotedClaim(state?.verdict?.resolutionComment || pickResolutionComment(issue) || ''),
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

/**
 * The chain behind one work item, read once: `{ state, current, visits, hiddenCount, truncated, omitted }`.
 * `omitted`: how many visits this user may see come before the MAX_VISITS returned.
 * `current` is the work item itself with `fields` (null when it repeats nothing: nothing is read then).
 */
export async function loadHistory(issueKey, fields = CURRENT_FIELDS, { state: known } = {}) {
  // A caller that has just read this work item's Ghostline record passes it in (`state`), so it is not read twice.
  const state = known !== undefined ? known : await readState(issueKey);
  if (!recurrenceKeys(state).length) return { state, current: null, visits: [], hiddenCount: 0, truncated: false, omitted: 0 };
  const [current, chain] = await Promise.all([getIssue(issueKey, fields), walkChain(issueKey, state)]);
  const ordered = orderVisits(chain.visits, current?.fields?.created ?? null);
  // A hidden visit may fall between any two shown ones: a repair's held days would run past it.
  const visits = chain.hiddenCount > 0 ? ordered.map((v) => ({ ...v, heldDays: null })) : ordered;
  // The latest visits matter most: they say what was tried last.
  const shown = visits.slice(-MAX_VISITS);
  const omitted = visits.length - shown.length;
  return { state, current, visits: shown, hiddenCount: chain.hiddenCount, truncated: chain.truncated || omitted > 0, omitted };
}

/**
 * – -> { visits: [{ issueKey, summary, reportedAt, resolvedAt, assignee, verdictStatus, claim, heldDays }],
 *        hiddenCount, truncated, current: { issueKey, reportedAt }, spanDays }
 * `visits` is empty for a work item that repeats nothing (and the panel shows nothing). With a hidden
 * visit (`hiddenCount` > 0), `heldDays` and `spanDays` are null: the hidden one can't be placed.
 */
export async function handleGetRepairHistory(req) {
  const issueKey = issueKeyFromContext(req);
  const h = await loadHistory(issueKey);
  const reportedAt = h.current?.fields?.created ?? null;
  return {
    visits: h.visits,
    hiddenCount: h.hiddenCount,
    truncated: h.truncated,
    current: { issueKey, reportedAt },
    spanDays: h.hiddenCount > 0 ? null : spanDays(h.visits, reportedAt),
  };
}

definePanelResolver('getRepairHistory', handleGetRepairHistory);
