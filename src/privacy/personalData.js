// Atlassian personal data reporting (#128).
// https://developer.atlassian.com/platform/forge/user-privacy-guidelines/
// https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/
//
// Ghostline stores Atlassian account IDs in four places. Nothing else it keeps is tied to an account:
// the `ghostline` issue property keeps no account IDs (src/privacy/minimize.js).
//   - Forge SQL review_decisions.reviewer_account_id  who decided a review (calibration history)
//   - KVS settings:v1.updatedBy                        the admin who last saved the settings
//   - KVS calibrationReset:<PROJECT>.by                the admin who last reset a project's calibration
//   - KVS capturer:<ISSUEKEY>:<filename>.by            who captured an after photo in the panel, so that
//                                                      person can't review their own fix (security/capturer.js)
//
// Once a week (scheduledTrigger ghostline-personal-data-report) every stored account is reported with
// the time Ghostline stored it. Atlassian answers per account:
//   closed  -> the account was closed: erase it everywhere above (the decision itself stays, anonymous);
//   updated -> the profile changed: nothing to refresh, Ghostline stores no profile data, only the ID.
// The default reporting cycle is 7 days; a run inside the cycle is skipped, so no account is reported
// more often than that.
//
// Needs the `report:personal-data` scope. Installations must consent to the version that adds it.
// Without that permission the API answers 401/403: the run records that and stops.
import { privacy } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { listReviewerAccounts, eraseReviewerAccount } from '../store/sql.js';
import { SETTINGS_KEY, CALIBRATION_RESET_PREFIX, _resetSettingsMemo } from '../settings.js';
import { CAPTURER_PREFIX } from '../security/capturer.js';

export const REPORT_STATE_KEY = 'privacy:report';
/** Atlassian's default cycle period. */
export const CYCLE_MS = 7 * 24 * 3600 * 1000;
/** A weekly trigger fires every ~7 days; allow it to run a little early (clock skew), never twice in a week. */
export const MIN_GAP_MS = CYCLE_MS - 12 * 3600 * 1000;
/** Accounts per /app/report-accounts call (the @forge/api helper caps a call at 90). */
export const BATCH = 90;
/** Stop sending new batches after this; the scheduled function has a 55 s default timeout. */
export const BUDGET_MS = 40 * 1000;

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const errMsg = (e) => (e?.message ? String(e.message) : e?.status ? `HTTP ${e.status}` : String(e));
const validIso = (s) => (typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null);

/** Keep the latest time per account. */
function note(map, accountId, at, fallback) {
  if (typeof accountId !== 'string' || !accountId.trim()) return;
  const iso = validIso(at) || fallback;
  const prev = map.get(accountId);
  if (!prev || iso > prev) map.set(accountId, iso);
}

/** Capture records read per run (one per after photo captured in the panel): 200 pages of 100. */
const MAX_CAPTURE_PAGES = 200;

/** Every KVS record whose key starts with `prefix` ({key, value}), up to `maxPages` pages of 100. */
async function recordsWithPrefix(prefix, maxPages) {
  const out = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const { results = [], nextCursor } = (await q.getMany()) ?? {};
    out.push(...results);
    if (!nextCursor || !results.length) break;
    cursor = nextCursor;
  }
  return out;
}

/** Every calibrationReset:<PROJECT> record ({key, value}). */
const calibrationResets = () => recordsWithPrefix(CALIBRATION_RESET_PREFIX, 50);

/** Every capturer:<ISSUEKEY>:<filename> record ({key, value}). */
const captureRecords = () => recordsWithPrefix(CAPTURER_PREFIX, MAX_CAPTURE_PAGES);

/**
 * Every account ID Ghostline stores, with the time it was stored (ISO).
 * @returns {Promise<{accountId:string, updatedAt:string}[]>}
 */
export async function collectAccounts({ now = Date.now() } = {}) {
  const fallback = new Date(now).toISOString();
  const map = new Map();
  for (const [accountId, at] of await listReviewerAccounts()) note(map, accountId, at, fallback);
  const settings = await kvs.get(SETTINGS_KEY);
  if (isObj(settings)) note(map, settings.updatedBy, settings.updatedAt, fallback);
  for (const r of await calibrationResets()) if (isObj(r?.value)) note(map, r.value.by, r.value.at, fallback);
  for (const r of await captureRecords()) if (isObj(r?.value)) note(map, r.value.by, r.value.at, fallback);
  return [...map].map(([accountId, updatedAt]) => ({ accountId, updatedAt })).sort((a, b) => a.accountId.localeCompare(b.accountId));
}

/**
 * Erase one closed account from everything Ghostline stores. Idempotent.
 * @returns {Promise<{reviews:number, settings:boolean, calibrationResets:number, captures:number}>}
 */
export async function eraseAccount(accountId) {
  const out = { reviews: 0, settings: false, calibrationResets: 0, captures: 0 };
  if (!accountId) return out;
  out.reviews = await eraseReviewerAccount(accountId);
  const settings = await kvs.get(SETTINGS_KEY);
  if (isObj(settings) && settings.updatedBy === accountId) {
    await kvs.set(SETTINGS_KEY, { ...settings, updatedBy: null });
    _resetSettingsMemo();
    out.settings = true;
  }
  for (const r of await calibrationResets()) {
    if (isObj(r?.value) && r.value.by === accountId) {
      await kvs.set(r.key, { ...r.value, by: null });
      out.calibrationResets++;
    }
  }
  // A capture record only says who captured the photo: without the account there is nothing to keep.
  for (const r of await captureRecords()) {
    if (isObj(r?.value) && r.value.by === accountId) {
      await kvs.delete(r.key);
      out.captures++;
    }
  }
  return out;
}

/** True when the reporting API refused for lack of the scope / authorisation. */
export function isScopeError(e) {
  const status = Number(e?.status);
  return status === 401 || status === 403 || /scope|forbidden|unauthori[sz]ed|not allowed/i.test(String(e?.message ?? ''));
}

/**
 * One reporting run: collect, report in batches of 90, erase closed accounts.
 * @param {{now?:number, force?:boolean, report?:Function, budgetMs?:number}} [opts]
 *   report: (accounts) => Promise<{accountId, status}[]> (defaults to privacy.reportPersonalData)
 */
export async function reportPersonalData({ now = Date.now(), force = false, report = null, budgetMs = BUDGET_MS } = {}) {
  const started = Date.now();
  const last = await kvs.get(REPORT_STATE_KEY).catch(() => null);
  const lastAt = Date.parse(last?.lastRunAt ?? '');
  if (!force && Number.isFinite(lastAt) && now - lastAt < MIN_GAP_MS) {
    return { skipped: 'inside-cycle', lastRunAt: last.lastRunAt };
  }
  const send = report ?? ((accounts) => privacy.reportPersonalData(accounts));
  const accounts = await collectAccounts({ now });
  const result = { reported: 0, closed: 0, updated: 0, erased: { reviews: 0, settings: 0, calibrationResets: 0, captures: 0 }, partial: false, error: null };
  for (let i = 0; i < accounts.length; i += BATCH) {
    if (Date.now() - started > budgetMs) {
      result.partial = true; // the rest are reported next week
      break;
    }
    const batch = accounts.slice(i, i + BATCH);
    let answers;
    try {
      answers = (await send(batch)) ?? [];
    } catch (e) {
      result.error = isScopeError(e)
        ? 'The personal data reporting API refused the request: the app needs the report:personal-data scope.'
        : `Personal data report failed: ${errMsg(e)}`;
      console.warn(`[ghostline] ${result.error}`);
      break;
    }
    result.reported += batch.length;
    for (const a of Array.isArray(answers) ? answers : []) {
      if (a?.status === 'closed') {
        result.closed++;
        const erased = await eraseAccount(a.accountId);
        result.erased.reviews += erased.reviews;
        result.erased.settings += erased.settings ? 1 : 0;
        result.erased.calibrationResets += erased.calibrationResets;
        result.erased.captures += erased.captures;
      } else if (a?.status === 'updated') {
        // Ghostline keeps no profile data (names, emails, avatars) for these accounts: nothing to refresh.
        result.updated++;
      }
    }
  }
  // Only a run that reached Atlassian starts a new cycle; a refused run is retried next week.
  if (!result.error) {
    await kvs.set(REPORT_STATE_KEY, { lastRunAt: new Date(now).toISOString(), accounts: accounts.length, closed: result.closed, partial: result.partial });
  }
  console.log(
    `[ghostline] personal data report: ${result.reported}/${accounts.length} account(s) reported, ${result.closed} closed (erased), ${result.updated} updated${result.partial ? ', partial' : ''}${result.error ? ', failed' : ''}`,
  );
  return { ...result, accounts: accounts.length };
}

/** scheduledTrigger handler (weekly). The return value is ignored by Forge; it never throws. */
export async function personalDataReport() {
  try {
    return await reportPersonalData();
  } catch (e) {
    console.warn(`[ghostline] personal data report failed: ${errMsg(e)}`);
    return { error: errMsg(e) };
  }
}
