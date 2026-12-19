/**
 * The Usage section's budget line (#80): this month's Claude spend against the site's monthly AI budget
 * (settings.thresholds.monthlyBudgetUsd, 0 = no limit). The spend is the guard's own running total
 * (getUsage().budget.spentUsd from src/pipeline/budget.js), so the page shows what the guard decides by.
 */
export const BUDGET_WARN_FRACTION = 0.8;

const usd = (n) => `$${Number(n).toFixed(2)}`;
const wholeUsd = (n) => `$${Math.round(Number(n))}`;

/** "January 1" for the first day of the month after `month` ('YYYY-MM'), or null. */
export function nextMonthStart(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 1)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/**
 * @param {{spentUsd?:number|null, budgetUsd?:number|null, month?:string|null}} args budgetUsd = the saved budget
 * @returns {{tone:'idle'|'review'|'fail', warn:boolean, paused:boolean, head:string, rest:string}}
 */
export function budgetLine({ spentUsd = null, budgetUsd = null, month = null } = {}) {
  const budget = Number(budgetUsd);
  if (!Number.isFinite(budget) || budget <= 0) {
    return { tone: 'idle', warn: false, paused: false, head: 'No monthly AI budget.', rest: 'Claude use on this site is not capped.' };
  }
  const spent = spentUsd == null || spentUsd === '' ? NaN : Number(spentUsd);
  if (!Number.isFinite(spent) || spent < 0) {
    return {
      tone: 'idle',
      warn: false,
      paused: false,
      head: `Monthly AI budget: ${wholeUsd(budget)}.`,
      rest: 'This month’s spend could not be read; the visual check keeps running.',
    };
  }
  const head = `This month: ${usd(spent)} of ${wholeUsd(budget)}.`;
  const fraction = spent / budget;
  const resume = nextMonthStart(month);
  if (fraction >= 1) {
    return {
      tone: 'fail',
      warn: true,
      paused: true,
      head,
      rest: `The visual check is paused${resume ? ` until ${resume}` : ''}: new verdicts go to a reviewer, and photo checks keep running. Raise the budget to resume now.`,
    };
  }
  if (fraction >= BUDGET_WARN_FRACTION) {
    return {
      tone: 'review',
      warn: true,
      paused: false,
      head,
      rest: `${Math.floor(fraction * 100)}% used. At ${wholeUsd(budget)} the visual check pauses${resume ? ` until ${resume}` : ''}; photo checks keep running.`,
    };
  }
  return { tone: 'idle', warn: false, paused: false, head, rest: `At ${wholeUsd(budget)} the visual check pauses until next month.` };
}
