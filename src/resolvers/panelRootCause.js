// The root-cause work item for a spot that keeps coming back (#157, part 2).
//
// The repair history (panelHistory.js) shows that a spot was closed as fixed before and failed again.
// This file lets the person looking at it open ONE work item for the cause:
//
//   getRootCause    the root-cause work item already linked to this one, if any, and whether this user
//                   may open one
//   openRootCause   creates it in the same project: a table of every visit, links to each, two labels
//
// Rules:
//   - It writes to Jira, so it only runs on an explicit, confirmed click: `openRootCause` refuses a call
//     without `confirmed: true`.
//   - The work item is created as the user, never as the app, so Jira's own create permission, required
//     fields and screens apply, and the user is its reporter. Its links are made as the user too, so
//     Jira's Link issues permission applies on every work item it is linked to.
//   - Idempotent. The root-cause item is found through this work item's links and its
//     `ghostline-root-cause` label, so a second click (or a second person) gets the existing item back.
//     A later repeat of the spot finds it through the earlier visits' links too (FAC-12 repeats FAC-7,
//     whose root-cause item is already linked), so the spot never gets a second one.
//     KVS holds a lock for the length of the create, and the links are read again once the lock is held
//     (another tab may have created the item between the first look and the lock). KVS also keeps the
//     new item's key when Jira refused to link it to this work item or to label it, so a second click
//     finds it.
//     The lock expires on its own (KVS TTL, CREATE_LOCK_MS) and is never deleted for being old; see
//     takeCreateLock / releaseCreateLock for how a run that crashed is taken over safely.
//   - The item also gets `ghostline-exempt` (it has no photo, so the Done gate must not ask an
//     investigation item for one), but only when the person who clicked is a reviewer (canReview: project
//     admin or Jira admin): the Done gate honours the label only when an admin added it (#490). For anyone else the item is created without it and `warnings` says so, so the
//     confirmation is honest that an admin must add the label before the item can be closed.
//   - Nothing is copied out of a restricted work item. The new item can be read by everyone who can
//     browse the project, so a visit that has an issue security level, or sits in another project, is
//     a row that names nothing: its key is only on the link, which Jira shows to those allowed to see
//     it. When the work item itself has a security level, its summary is not copied either.
//   - A refusal from Jira (400, 403) becomes a plain sentence for the panel, never an exception.
// Registered on the panel resolver from src/index.js (like panelSample.js).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { addLabels, getIssue, getIssueAsUser, getState as readState } from '../pipeline/jira.js';
import { siteBaseUrl } from '../pipeline/historyComment.js';
import { cleanUserText } from '../rovo/untrusted.js';
import { canReview } from '../security/access.js';
import { writeExemptGrant } from '../security/exemptGrant.js';
import { EXEMPT_LABEL, errorText, pickIssueType, readJson } from './sampleData.js';
import { definePanelResolver, issueKeyFromContext, recurrenceKeys, userHasPermissions, UserError } from './panel.js';
import { loadHistory, MAX_VISITS } from './panelHistory.js';

export const ROOT_CAUSE_LABEL = 'ghostline-root-cause';
/** Linked work items looked at to find the root-cause item. */
export const MAX_LINKS = 25;
/** A create that has not finished after this long is treated as abandoned: its lock expires (KVS TTL). */
export const CREATE_LOCK_MS = 60 * 1000;
/** A run lets its lock expire, rather than delete it, when less than this is left on it (see releaseCreateLock). */
export const LOCK_RELEASE_MARGIN_MS = 5 * 1000;

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
const LINK_FIELDS = ['project', 'issuelinks'];
const CURRENT_FIELDS = ['summary', 'created', 'project', 'issuetype', 'issuelinks', 'security'];
const ROOT_FIELDS = ['summary', 'status', 'labels', 'created'];
const VISIT_GUARD_FIELDS = ['project', 'security'];
const errMsg = (e) => (e?.message ? String(e.message) : String(e));
const time = (v) => {
  const t = Date.parse(v ?? '');
  return Number.isFinite(t) ? t : null;
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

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

/** What a row says in place of the key of a work item that has an issue security level or sits in another project. */
export const RESTRICTED_ITEM = 'A restricted work item';

/** The summary when there is nothing to quote, or nothing that may be quoted. */
export const GENERIC_SUMMARY = 'Repeat failure at a spot that keeps coming back';

/**
 * "Repeat failure: <summary>", one clean line, inside Jira's 255 character limit. `restricted`: the work
 * item has an issue security level, so its summary is not copied into an item the whole project reads.
 */
export function rootCauseSummary(summary, { restricted = false } = {}) {
  const clean = restricted ? '' : cleanUserText(summary, 200);
  return clean ? `Repeat failure: ${clean}` : GENERIC_SUMMARY;
}

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });
const cell = (type, ...content) => ({ type, content: [para(...content)] });
/** A calendar day in UTC: the table labels it so, since readers in other zones see the same description. */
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
 * `visits` come from loadHistory: only work items this user can browse, with `claim` already cleaned
 * and quoted. A visit marked `restricted` is a row that names nothing, not even its key: the link to it
 * carries the key, and Jira shows a link only to those allowed to see the work item. The same goes for
 * `current.restricted` (the work item reported now has an issue security level).
 */
export function rootCauseDescription({ visits = [], current, base = null }) {
  const site = typeof base === 'string' && /^https:\/\//.test(base) ? base.replace(/\/+$/, '') : null;
  const ref = (k) => (site ? { type: 'inlineCard', attrs: { url: `${site}/browse/${encodeURIComponent(k)}` } } : text(k, [{ type: 'strong' }]));
  const plain = (t) => text(t || '–');
  const header = ['Visit', 'Work item', 'Closed as fixed (UTC)', 'Repair held', 'What the technician wrote'].map((h) => cell('tableHeader', text(h, [{ type: 'strong' }])));
  const rows = visits.map((v, i) => ({
    type: 'tableRow',
    content: [
      cell('tableCell', plain(String(i + 1))),
      cell('tableCell', v.restricted ? plain(RESTRICTED_ITEM) : ref(v.issueKey)),
      cell('tableCell', plain(v.restricted ? null : day(v.resolvedAt))),
      cell('tableCell', plain(v.restricted ? null : heldText(v.heldDays))),
      cell('tableCell', plain(v.restricted ? 'See the linked work items' : v.claim)),
    ],
  }));
  rows.push({
    type: 'tableRow',
    content: [
      cell('tableCell', plain(String(visits.length + 1))),
      cell('tableCell', current.restricted ? plain(RESTRICTED_ITEM) : ref(current.issueKey)),
      cell('tableCell', plain(!current.restricted && day(current.reportedAt) ? `Reported ${day(current.reportedAt)} (UTC)` : 'Reported again')),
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
 * True when what a visit says may be copied into a work item the whole project can read: it is in that
 * project and has no issue security level. Anything unknown counts as restricted.
 */
export function mayCopyFrom(issue, projectKey) {
  const f = issue?.fields;
  return Boolean(f && projectKey && f.project?.key === projectKey && !f.security);
}

/**
 * The visits as they go into the description, with "Repair held" taken off a visit whose next visit (or,
 * for the latest, the work item reported now) is restricted: the date it was closed plus the days it held
 * would give away when the restricted work item was reported.
 */
export function guardHeldDays(visits = [], currentRestricted = false) {
  return visits.map((v, i) => {
    const nextRestricted = i + 1 < visits.length ? Boolean(visits[i + 1]?.restricted) : Boolean(currentRestricted);
    return nextRestricted && v.heldDays != null ? { ...v, heldDays: null } : v;
  });
}

/** What to tell the user when Jira refuses the create. Never the raw response, never a stack. */
export function createRefusal(status, message, projectKey) {
  const where = projectKey || 'this project';
  if (status === 401 || status === 403) return `Jira did not let you create a work item in ${where}. Ask a project admin for the Create work items permission.`;
  const detail = cleanUserText(message, 200);
  return detail ? `Jira did not create the work item: ${detail}` : `Jira did not create the work item in ${where}.`;
}

// ---------------------------------------------------------------------------------------------
// Finding the root-cause work item
// ---------------------------------------------------------------------------------------------

const keptKey = (issueKey) => `rootcause:${String(issueKey).toUpperCase()}`;

/** The labelled root-cause items among these keys, oldest first. */
async function labelledRoots(keys) {
  const linked = await Promise.all(keys.map((k) => getIssue(k, ROOT_FIELDS).catch(() => null)));
  return linked
    .filter((i) => i?.key && (i.fields?.labels ?? []).includes(ROOT_CAUSE_LABEL))
    .sort((a, b) => (time(a.fields?.created) ?? 0) - (time(b.fields?.created) ?? 0));
}

/** The items whose keys were kept for these work items (created there, but not linked or not labelled). */
async function keptRoots(issueKeys) {
  const kept = await Promise.all(issueKeys.map((k) => kvs.get(keptKey(k)).catch(() => null)));
  const keys = [...new Set(kept.map((v) => v?.issueKey).filter(Boolean).map(String))];
  // Gone from Jira means gone.
  const items = await Promise.all(keys.map((k) => getIssue(k, ROOT_FIELDS).catch(() => null)));
  return items.filter((i) => i?.key);
}

/**
 * The root-cause item linked to this work item: `{ issueKey, summary, statusName, done }`, `{ hidden: true }`
 * when one exists that this user can't browse, or null. Read from the links (not from search, which can
 * miss a work item created seconds ago), then from the key kept when a link or the labels were refused.
 * `current` is the work item with its `issuelinks`. Read-only; also used by the Rovo find-recurrences action.
 * `earlierKeys`: earlier visits to the same spot that this user can read. When nothing is linked to this
 * work item, the root-cause item linked to one of them (or kept for one of them) is the spot's root cause.
 */
export async function findRootCause(issueKey, current, earlierKeys = []) {
  const self = String(issueKey).toUpperCase();
  const own = linkedKeys(current).slice(0, MAX_LINKS);
  let roots = await labelledRoots(own);
  // Created here but Jira would not link it (or label it): the key was kept.
  if (!roots.length) roots = await keptRoots([self]);
  if (!roots.length) {
    const earlier = [...new Set((earlierKeys ?? []).map((k) => String(k).toUpperCase()).filter((k) => k && k !== self))].slice(0, MAX_VISITS);
    if (earlier.length) {
      const issues = await Promise.all(earlier.map((k) => getIssue(k, LINK_FIELDS).catch(() => null)));
      const skip = new Set([self, ...own, ...earlier]);
      const keys = [...new Set(issues.flatMap((i) => linkedKeys(i)))].filter((k) => !skip.has(k)).slice(0, MAX_LINKS);
      roots = await labelledRoots(keys);
      if (!roots.length) roots = await keptRoots(earlier);
    }
  }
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

/**
 * – -> { rootCause: { issueKey, summary, statusName, done } | { hidden: true } | null, canCreate }
 * `canCreate`: this work item repeats an earlier one, no root-cause item is linked yet, and the user may
 * create work items in the project. A work item that repeats nothing answers `{ rootCause: null,
 * canCreate: false }` without reading anything else.
 */
export async function handleGetRootCause(req) {
  const issueKey = issueKeyFromContext(req);
  const state = await readState(issueKey);
  const repeats = recurrenceKeys(state);
  if (!repeats.length) return { rootCause: null, canCreate: false };
  const current = await getIssue(issueKey, LINK_FIELDS);
  // Only earlier work items this user can read are looked through for the spot's root-cause item.
  const candidates = [...new Set(repeats)].slice(0, MAX_VISITS);
  const readable = current ? (await Promise.all(candidates.map(async (k) => ((await getIssueAsUser(k).catch(() => null)) ? k : null)))).filter(Boolean) : [];
  const rootCause = current ? await findRootCause(issueKey, current, readable) : null;
  const projectKey = current?.fields?.project?.key ?? null;
  const canCreate = Boolean(!rootCause && projectKey) && (await userHasPermissions({ projectKey }, ['CREATE_ISSUES']).catch(() => false));
  return { rootCause, canCreate };
}

// ---------------------------------------------------------------------------------------------
// Opening the root-cause work item
// ---------------------------------------------------------------------------------------------

const lockKey = (issueKey) => `lock:rootcause:${issueKey.toUpperCase()}`;

const LOCK_TTL = { value: CREATE_LOCK_MS / 1000, unit: 'SECONDS' };
const newToken = () =>
  typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/** When a stored lock stops counting: its own `until`, else (a lock written before `until` existed) `at` + CREATE_LOCK_MS. */
const lockUntil = (held) => time(held?.until) ?? (time(held?.at) ?? 0) + CREATE_LOCK_MS;
const lockLive = (held) => Boolean(held) && Date.now() < lockUntil(held);

/**
 * One create per work item at a time. -> the lock taken (`{ token, at, until }`, hand it to
 * releaseCreateLock), or null when another run holds it.
 *
 * The lock is written with FAIL_IF_EXISTS and a TTL, so a run that crashed or timed out leaves a lock
 * that expires on its own; nothing ever deletes a lock for being old. KVS may keep (and return) an
 * expired key for a while before it is purged, and FAIL_IF_EXISTS may still see it, so a lock that has
 * expired is taken over with one atomic swap (OVERRIDE, returnValue PREVIOUS): the run whose swap
 * replaced the expired (or vanished) lock wins. Of any number of runs racing for the same expired lock
 * exactly one sees it as the previous value; every other one sees the winner's live lock and backs off.
 * Residual: a run that loses that race has written its own (live) lock over the winner's, so the
 * winner's release does not delete it and the lock simply expires, at most CREATE_LOCK_MS later. A
 * second click in that time finds the item the winner created; only a winner that failed leaves the
 * next click waiting, for under a minute.
 */
export async function takeCreateLock(issueKey) {
  const key = lockKey(issueKey);
  if (lockLive(await kvs.get(key).catch(() => null))) return null;
  const fresh = () => {
    const now = Date.now();
    return { token: newToken(), at: new Date(now).toISOString(), until: new Date(now + CREATE_LOCK_MS).toISOString() };
  };
  let mine = fresh();
  try {
    await kvs.set(key, mine, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return mine;
  } catch {
    // The key exists: just taken by another run, or expired and not purged yet. (Or KVS refused the write.)
  }
  if (lockLive(await kvs.get(key).catch(() => null))) return null;
  mine = fresh();
  let previous;
  try {
    previous = await kvs.set(key, mine, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', ttl: LOCK_TTL });
  } catch {
    return null;
  }
  return lockLive(previous?.value) ? null : mine;
}

/**
 * Lets go of a lock taken by takeCreateLock, only while it is still this run's: a run that outlived its
 * lock may find another run's lock in its place, and must leave that one alone. A lock about to expire
 * is left to expire (TTL) rather than deleted, so the delete can never land just after a takeover.
 */
export async function releaseCreateLock(issueKey, mine) {
  if (!mine?.token) return;
  const key = lockKey(issueKey);
  const held = await kvs.get(key).catch(() => null);
  if (held?.token !== mine.token) return;
  if (Date.now() >= lockUntil(mine) - LOCK_RELEASE_MARGIN_MS) return;
  await kvs.delete(key).catch(() => {});
}

async function workTypes(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=${'50'}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new UserError(createRefusal(res.status, await errorText(res), projectKey));
  const body = (await readJson(res)) ?? {};
  return body.issueTypes ?? body.values ?? [];
}

async function createAsUser(fields) {
  return api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
}

/**
 * Links two work items as the user, so Jira's Link issues permission and issue security apply on both
 * (the shared linkIssues in pipeline/jira.js runs as the app). Rejects when Jira refuses.
 */
async function linkAsUser(inwardKey, outwardKey, typeName = 'Relates') {
  const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ type: { name: typeName }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } }),
  });
  if (!res.ok) throw new Error(`link ${inwardKey} -> ${outwardKey}: ${res.status} ${cleanUserText(await errorText(res), 120)}`);
}

/**
 * { confirmed: true } -> { issueKey, created, issueType?, linked?, warnings? } | { hidden: true, created: false }
 * Creates the root-cause work item as the user, or returns the one already linked. Refused without
 * `confirmed: true` (the panel asks first), when no earlier visit is visible to this user (there is no
 * history to hand over) and when they can't create work items in the project.
 */
export async function handleOpenRootCause(req) {
  const issueKey = issueKeyFromContext(req);
  if (req?.payload?.confirmed !== true) throw new UserError('Confirm before a root-cause work item is created.');
  const h = await loadHistory(issueKey, CURRENT_FIELDS);
  if (!h.current || !h.visits.length) throw new UserError('No earlier repair of this spot is recorded on this work item.');
  // The visits loadHistory returns are the ones this user can read.
  const visitKeys = h.visits.map((v) => v.issueKey);
  const existing = await findRootCause(issueKey, h.current, visitKeys);
  if (existing) return existing.hidden ? { hidden: true, created: false } : { issueKey: existing.issueKey, created: false };
  const projectKey = h.current.fields?.project?.key;
  if (!projectKey || !(await userHasPermissions({ projectKey }, ['CREATE_ISSUES']))) {
    throw new UserError(`You don't have permission to create work items in ${projectKey || 'this project'}.`);
  }
  const lock = await takeCreateLock(issueKey);
  if (!lock) throw new UserError('A root-cause work item is already being opened for this spot. Try again in a moment.');
  try {
    // Look again now that the lock is held: another tab may have created and linked the item after the
    // look above and released the lock before this call took it.
    const fresh = await getIssue(issueKey, LINK_FIELDS).catch(() => null);
    if (!fresh) throw new UserError('Jira did not answer when checking for an existing root-cause work item. Try again in a moment.');
    const again = await findRootCause(issueKey, fresh, visitKeys);
    if (again) return again.hidden ? { hidden: true, created: false } : { issueKey: again.issueKey, created: false };
    const type = pickRootCauseType(await workTypes(projectKey), h.current.fields?.issuetype?.id ?? null);
    if (!type) throw new UserError(`${projectKey} has no standard work type to open a root-cause work item with.`);
    // The new item is readable by the whole project, so nothing is copied out of a work item that has an
    // issue security level: not this one's summary or key, and not a restricted visit's. They are linked.
    const restricted = Boolean(h.current.fields?.security);
    const current = { issueKey, reportedAt: h.current.fields?.created ?? null, restricted };
    // The exempt label is added by the app after the create: set at create, the Done gate would count it
    // as added by the person who opened the item, and block Done once they are its assignee.
    const labels = [ROOT_CAUSE_LABEL];
    const checked = await Promise.all(
      h.visits.map(async (v) => (mayCopyFrom(await getIssue(v.issueKey, VISIT_GUARD_FIELDS).catch(() => null), projectKey) ? v : { ...v, restricted: true })),
    );
    // How long a repair held, next to the date it was closed, would date a restricted next visit.
    const visits = guardHeldDays(checked, restricted);
    const fields = {
      project: { key: projectKey },
      issuetype: { id: type.id },
      summary: rootCauseSummary(h.current.fields?.summary, { restricted }),
      description: rootCauseDescription({ visits, current, base: await siteBaseUrl(h.current) }),
    };
    const warnings = [];
    let res = await createAsUser({ ...fields, labels });
    const labelled = res.ok;
    if (!res.ok && res.status === 400) {
      const msg = await errorText(res);
      // Labels are not on this project's create screen: create without, then label as the app.
      if (!/label/i.test(msg)) throw new UserError(createRefusal(400, msg, projectKey));
      res = await createAsUser(fields);
    }
    if (!res.ok) throw new UserError(createRefusal(res.status, await errorText(res), projectKey));
    const created = (await readJson(res)) ?? {};
    if (!created.key) throw new UserError('Jira created the work item but did not say where. Look for "Repeat failure" in the project before trying again.');
    // The Done gate honours the exempt label only when an admin added it (#490), so a click by anyone who
    // is not a reviewer creates the item without it and says so. The app adds it for a reviewer's click, so
    // the opener is not "the person whose fix is judged" when they take the item on.
    const exempt = await canReview({ projectKey }).catch(() => false);
    if (!exempt) warnings.push('exempt');
    const grantAt = new Date().toISOString(); // before the label add, so its history entry is never older than the record
    const wanted = [...(labelled ? [] : labels), ...(exempt ? [EXEMPT_LABEL] : [])];
    try {
      await addLabels(created.key, wanted);
      // The gate honours the label from the app's own account only with this app-written record, written once the add succeeded.
      if (exempt && created.id) {
        const wrote = await writeExemptGrant(created.id, grantAt).catch((e) => (console.warn(`[ghostline] root cause ${created.key}: exempt record not written: ${errMsg(e)}`), false));
        if (!wrote) warnings.push('exempt');
      }
    } catch (e) {
      warnings.push('labels');
      console.warn(`[ghostline] root cause ${created.key}: labels not set: ${errMsg(e)}`);
      // Without its label the links do not find it: keep the key, so a reload or a second click does.
      if (!labelled) await kvs.set(keptKey(issueKey), { issueKey: created.key, at: new Date().toISOString() }).catch(() => {});
    }
    // This work item first: its link is what a second click (or another tab) finds.
    let linked = 0;
    for (const key of [issueKey, ...h.visits.map((v) => v.issueKey).reverse()]) {
      try {
        await linkAsUser(created.key, key, 'Relates');
        linked++;
      } catch (e) {
        if (!warnings.includes('links')) warnings.push('links');
        console.warn(`[ghostline] root cause ${created.key}: link to ${key} failed: ${errMsg(e)}`);
        // Without its link to this work item a second click could not find it: keep the key instead.
        if (key === issueKey) await kvs.set(keptKey(issueKey), { issueKey: created.key, at: new Date().toISOString() }).catch(() => {});
      }
    }
    return { issueKey: created.key, created: true, issueType: type.name, linked, ...(warnings.length ? { warnings } : {}) };
  } finally {
    await releaseCreateLock(issueKey, lock);
  }
}

definePanelResolver('getRootCause', handleGetRootCause);
definePanelResolver('openRootCause', handleOpenRootCause);
