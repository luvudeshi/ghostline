/**
 * Per-install AI spend guard.
 *
 * Every install calls Claude with the same Anthropic key, so each site gets a monthly budget
 * (admin setting thresholds.monthlyBudgetUsd, default $40, 0 = no limit). callClaude asks
 * withinBudget() before every request; over budget it throws a ClaudeUnavailableError
 * (reason 'budget') that verifyFix turns into a Needs review verdict. The photo checks still run.
 *
 * The month's running total (spend:<YYYY-MM>) only grows when a job ends, so parallel jobs cannot see
 * each other's spend. Each job therefore also holds a reservation (spendres:<YYYY-MM>:<jobId>, one key
 * per job so no two writers touch the same key): before a call it writes its settled cost plus the
 * call's estimate, then sums the other jobs' reservations. Write-then-read means that of two jobs
 * racing for the last dollars at least one sees the other and stops. After the call the reservation is
 * settled to the job's actual cost; at job end the total takes it and the reservation is deleted. It FAILS OPEN: if the settings or the total cannot be read, or the stored value is
 * malformed, the call is allowed (and logged). The guard must never be what blocks a verdict.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { getSettings, monthKey, spendKey, spendFromStored, currentUsageScope, costOf, RESERVE_PREFIX, RESERVE_TTL } from '../settings.js';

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

/** The month's running spend in USD, or null when it cannot be read or is malformed. Never throws. */
export async function readMonthSpend(month = monthKey()) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${SPEND_READ_TIMEOUT_MS / 1000}s`)), SPEND_READ_TIMEOUT_MS);
    });
    const spent = spendFromStored(await Promise.race([kvs.get(spendKey(month)), timeout]));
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
    // Calls made earlier in this job are not in the stored total yet (it is written when the job ends).
    const inJob = Number(scope?.record?.costUsd) > 0 ? Number(scope.record.costUsd) : 0;
    const estimate = Number(estimateUsd) > 0 ? Number(estimateUsd) : 0;
    const key = reservationKey(month, scope);
    await kvs.set(key, { costUsd: inJob + estimate }, { ttl: RESERVE_TTL });
    const others = await sumReservations(month, key);
    const spentUsd = stored + others + inJob + estimate;
    const ok = spentUsd < budgetUsd;
    if (!ok) warnOnce(`monthly AI budget reached ($${spentUsd.toFixed(2)} of $${budgetUsd}); visual check skipped, photo checks still run`);
    const settle = async () => {
      const actual = Number(scope?.record?.costUsd) > 0 ? Number(scope.record.costUsd) : 0;
      try {
        if (scope && actual > 0) await kvs.set(key, { costUsd: actual }, { ttl: RESERVE_TTL });
        else await kvs.delete(key);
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

/** One reservation key per job (stable across its calls), or a one-off key for a call outside a job. */
function reservationKey(month, scope) {
  const id = Math.random().toString(36).slice(2, 12);
  if (!scope) return `${RESERVE_PREFIX}${month}:${id}`;
  scope.reservationKey ||= `${RESERVE_PREFIX}${month}:${id}`;
  return scope.reservationKey;
}

/** Sum of every other job's reservation this month. A read that fails counts as 0 (the guard fails open). */
async function sumReservations(month, ownKey) {
  let sum = 0;
  try {
    let cursor;
    for (let page = 0; page < 5; page++) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(`${RESERVE_PREFIX}${month}:`)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const res = await q.getMany();
      for (const r of res?.results || []) {
        const v = Number(r?.value?.costUsd);
        if (r.key !== ownKey && Number.isFinite(v) && v > 0) sum += v;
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
