/**
 * Per-install AI spend guard.
 *
 * Every install calls Claude with the same Anthropic key, so each site gets a monthly budget
 * (admin setting thresholds.monthlyBudgetUsd, default $40, 0 = no limit). callClaude asks
 * withinBudget() before every request; over budget it throws a ClaudeUnavailableError
 * (reason 'budget') that verifyFix turns into a Needs review verdict. The photo checks still run.
 *
 * The check is cheap: one KVS read of the month's running total (spend:<YYYY-MM>, kept by
 * src/settings.js when a job's usage is written), cached on the job's usage scope, so a job reads it
 * at most once. It FAILS OPEN: if the settings or the total cannot be read, or the stored value is
 * malformed, the call is allowed (and logged). The guard must never be what blocks a verdict.
 */
import { kvs } from '@forge/kvs';
import { getSettings, monthKey, spendKey, spendFromStored, currentUsageScope } from '../settings.js';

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
export async function withinBudget({ now = new Date() } = {}) {
  try {
    const budgetUsd = budgetFromSettings(await getSettings());
    if (!budgetUsd) return { ok: true, budgetUsd: 0, spentUsd: null };
    const month = monthKey(now);
    const scope = currentUsageScope();
    let stored;
    if (scope?.spendRead && scope.spendRead.month === month) stored = scope.spendRead.spentUsd;
    else {
      stored = await readMonthSpend(month);
      if (scope) scope.spendRead = { month, spentUsd: stored }; // one read per job, a failed one included
    }
    if (stored == null) return { ok: true, budgetUsd, spentUsd: null };
    // Calls made earlier in this job are not in the stored total yet (it is written when the job ends).
    const inJob = Number(scope?.record?.costUsd);
    const spentUsd = stored + (Number.isFinite(inJob) && inJob > 0 ? inJob : 0);
    const ok = spentUsd < budgetUsd;
    if (!ok) warnOnce(`monthly AI budget reached ($${spentUsd.toFixed(2)} of $${budgetUsd}); visual check skipped, photo checks still run`);
    return { ok, budgetUsd, spentUsd };
  } catch (e) {
    warnOnce(`budget check failed; call allowed: ${e?.message || e}`);
    return { ok: true, budgetUsd: 0, spentUsd: null };
  }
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
