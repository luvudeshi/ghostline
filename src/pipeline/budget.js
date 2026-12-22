/**
 * Per-install AI spend guard.
 *
 * Every install calls Claude with the same Anthropic key, so each site gets a monthly budget
 * (admin setting thresholds.monthlyBudgetUsd, default $40, 0 = no limit). callClaude asks
 * withinBudget() before every request; over budget it throws a ClaudeUnavailableError
 * (reason 'budget') that verifyFix turns into a Needs review verdict. The photo checks still run.
 *
 * A month's spend is the sum of one immutable ledger entry per finished job (spendlog:<YYYY-MM>:<id>,
 * written by src/settings.js) plus the legacy running total spend:<YYYY-MM>. Parallel jobs cannot see
 * each other's spend until a job ends, so they also hold reservations: spendres:<YYYY-MM>:<jobId> is
 * a job's settled cost and spendres:<YYYY-MM>:<jobId>:<callId> is one in-flight call's estimate. Every
 * call has its own key, so no two writers touch the same key and concurrent calls (even in one job)
 * each see the others. Write-then-read means that of two calls racing for the last dollars at least one
 * sees the other and stops. After the call its key is dropped and the job's settled key takes the actual
 * cost; at job end the ledger takes it and the settled key is dropped. It FAILS OPEN: if the settings or
 * the spend cannot be read, or the stored value is malformed, the call is allowed (and logged). The
 * guard must never be what blocks a verdict.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { getSettings, monthKey, spendKey, spendFromStored, currentUsageScope, costOf, RESERVE_PREFIX, RESERVE_TTL, SPENDLOG_PREFIX } from '../settings.js';

/** Reason shown on a verdict whose visual check was skipped because the budget is used up. */
export const BUDGET_PAUSED_REASON = 'AI check paused: this site reached its monthly Ghostline AI budget. Photo checks (reuse, timing, GPS) still ran.';
/** The admin page warns from this share of the budget. */
export const BUDGET_WARN_FRACTION = 0.8;
/** A spend read slower than this is treated as unavailable (the call is allowed). */
export const SPEND_READ_TIMEOUT_MS = 3000;

const WARN_EVERY_MS = 60 * 1000;
let lastWarnAt = 0;
function warnOnce(message) {
  const now = Date.now();
  if (now - lastWarnAt < WARN_EVERY_MS) return;
  lastWarnAt = now;
  console.warn(`[ghostline] ${message}`);
}

/** Pure: the monthly budget in USD from settings; 0 = no limit (also for a missing or malformed value). */
export function budgetFromSettings(settings) {
  const v = Number(settings?.thresholds?.monthlyBudgetUsd);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Most pages (100 entries each) of the month's ledger read per check; past it the check fails open. */
const LEDGER_MAX_PAGES = 100;

/** Sum of the month's per-job ledger entries. Throws when a page cannot be read or the ledger is too long. */
async function sumLedger(month) {
  let sum = 0;
  let cursor;
  for (let page = 0; page < LEDGER_MAX_PAGES; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(`${SPENDLOG_PREFIX}${month}:`)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const res = await q.getMany();
    for (const r of res?.results || []) {
      const v = Number(r?.value?.costUsd);
      if (Number.isFinite(v) && v > 0) sum += v;
    }
    cursor = res?.nextCursor;
    if (!cursor) return sum;
  }
  // shortcut: fails open past 10k jobs a month; add a rollup entry if a site ever gets there
  throw new Error(`more than ${LEDGER_MAX_PAGES * 100} ledger entries`);
}

/** The month's spend in USD (legacy total plus the ledger), or null when it cannot be read or is malformed. Never throws. */
export async function readMonthSpend(month = monthKey()) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${SPEND_READ_TIMEOUT_MS / 1000}s`)), SPEND_READ_TIMEOUT_MS);
    });
    const read = async () => {
      const [legacy, ledger] = await Promise.all([kvs.get(spendKey(month)), sumLedger(month)]);
      const base = spendFromStored(legacy);
      return base == null ? null : base + ledger;
    };
    const spent = await Promise.race([read(), timeout]);
    if (spent == null) warnOnce(`monthly spend total for ${month} is malformed; budget check skipped (call allowed)`);
    return spent;
  } catch (e) {
    warnOnce(`monthly spend total unavailable; budget check skipped (call allowed): ${e?.message || e}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * May this site make another Claude call this month? Never throws; any doubt answers ok: true.
 * @returns {Promise<{ok:boolean, budgetUsd:number, spentUsd:number|null}>} budgetUsd 0 = no limit;
 *          spentUsd null = the total could not be read (the call is allowed).
 */
export async function withinBudget({ now = new Date(), estimateUsd = 0 } = {}) {
  try {
    const budgetUsd = budgetFromSettings(await getSettings());
    if (!budgetUsd) return { ok: true, budgetUsd: 0, spentUsd: null };
    const month = monthKey(now);
    const stored = await readMonthSpend(month); // read every call: other jobs finish and raise it
    if (stored == null) return { ok: true, budgetUsd, spentUsd: null };
    const scope = currentUsageScope();
    // Calls of this job that already ended are not in the ledger yet (it is written when the job ends).
    const inJob = Number(scope?.record?.costUsd) > 0 ? Number(scope.record.costUsd) : 0;
    const estimate = Number(estimateUsd) > 0 ? Number(estimateUsd) : 0;
    const { jobKey, callKey } = reservationKeys(month, scope);
    await kvs.set(callKey, { costUsd: estimate }, { ttl: RESERVE_TTL });
    const others = await sumReservations(month, callKey, jobKey);
    const spentUsd = stored + others + inJob + estimate;
    const ok = spentUsd < budgetUsd;
    if (!ok) warnOnce(`monthly AI budget reached ($${spentUsd.toFixed(2)} of $${budgetUsd}); visual check skipped, photo checks still run`);
    const settle = async () => {
      const actual = Number(scope?.record?.costUsd) > 0 ? Number(scope.record.costUsd) : 0;
      try {
        await kvs.delete(callKey);
        // Other jobs see this job's settled cost until the ledger takes it at job end.
        if (scope && actual > 0) await kvs.set(jobKey, { costUsd: actual }, { ttl: RESERVE_TTL });
      } catch (e) {
        warnOnce(`budget reservation not settled (it expires on its own): ${e?.message || e}`);
      }
    };
    if (!ok) await settle();
    // Not enumerable, so the result still compares as plain data.
    return Object.defineProperty({ ok, budgetUsd, spentUsd }, 'settle', { value: ok ? settle : async () => {} });
  } catch (e) {
    warnOnce(`budget check failed; call allowed: ${e?.message || e}`);
    return { ok: true, budgetUsd: 0, spentUsd: null };
  }
}

/**
 * The job's settled-cost key (stable across its calls; scope.reservationKey is how job end finds it)
 * and a fresh key for this one call. Outside a job both are one-offs.
 */
function reservationKeys(month, scope) {
  const rand = () => Math.random().toString(36).slice(2, 12);
  const fresh = `${RESERVE_PREFIX}${month}:${rand()}`;
  const jobKey = scope ? (scope.reservationKey ||= fresh) : fresh;
  return { jobKey, callKey: `${jobKey}:${rand()}` };
}

/** Most pages (100 entries each) of reservations read per check; past it the check fails closed. */
export const RESERVE_MAX_PAGES = 100;

/**
 * Sum of every reservation this month except this call's own and this job's settled key (those are in
 * the caller's own cost). Other in-flight calls of the same job count. A failed read counts as 0.
 */
async function sumReservations(month, ownCallKey, ownJobKey) {
  let sum = 0;
  try {
    let cursor;
    for (let page = 0; ; page++) {
      if (page >= RESERVE_MAX_PAGES) {
        // Unread reservations could hide spend, so the check fails closed (over budget).
        console.warn(`[ghostline] more than ${RESERVE_MAX_PAGES * 100} budget reservations; treating the call as over budget`);
        return Infinity;
      }
      let q = kvs.query().where('key', WhereConditions.beginsWith(`${RESERVE_PREFIX}${month}:`)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const res = await q.getMany();
      for (const r of res?.results || []) {
        const v = Number(r?.value?.costUsd);
        if (r.key !== ownCallKey && r.key !== ownJobKey && Number.isFinite(v) && v > 0) sum += v;
      }
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
  } catch (e) {
    warnOnce(`other jobs' budget reservations unreadable; counted as 0: ${e?.message || e}`);
  }
  return sum;
}

/**
 * Worst-case cost of one call, reserved before it is sent: the prompt at about 3 characters a token
 * (an image block at a flat 1600 tokens, not its base64 length) plus the full output allowance.
 */
export function estimateCallCostUsd(model, { system = '', content = [], maxTokens = 0 } = {}) {
  let inputTokens = String(system).length / 3;
  for (const b of Array.isArray(content) ? content : []) inputTokens += b?.type === 'image' ? 1600 : String(b?.text ?? '').length / 3;
  return costOf(model, { input_tokens: Math.ceil(inputTokens), output_tokens: maxTokens });
}

/**
 * Admin page readout: this month's spend against the budget. Never throws.
 * @returns {Promise<{month:string, budgetUsd:number, spentUsd:number|null, fraction:number|null, warn:boolean, paused:boolean}>}
 */
export async function budgetStatus({ now = new Date(), settings = null } = {}) {
  const month = monthKey(now);
  let budgetUsd = 0;
  try {
    budgetUsd = budgetFromSettings(settings || (await getSettings()));
  } catch {
    /* no limit shown */
  }
  const spent = await readMonthSpend(month);
  const spentUsd = spent == null ? null : Math.round(spent * 100) / 100;
  const fraction = budgetUsd && spent != null ? spent / budgetUsd : null;
  return {
    month,
    budgetUsd,
    spentUsd,
    fraction: fraction == null ? null : Math.round(fraction * 1000) / 1000,
    warn: fraction != null && fraction >= BUDGET_WARN_FRACTION,
    paused: fraction != null && fraction >= 1,
  };
}
