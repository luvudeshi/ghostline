/**
 * The order the verdict screen's punch list shows its rows in (VerdictCard.jsx). The three questions lead
 * and Photo checks follows them, unless Photo checks decided the verdict: a hard flag stops the check
 * before any question is asked, and then Photo checks leads, as the reason.
 *
 * @param {{key: string}[]} rows  'forensics' (Photo checks) first, then the questions in QUESTIONS order
 * @param {{decisiveKey?: string|null, stoppedEarly?: boolean}} [opts]
 */
export function orderPunchRows(rows, { decisiveKey = null, stoppedEarly = false } = {}) {
  if (stoppedEarly || decisiveKey === 'forensics') return rows;
  return [...rows.filter((r) => r.key !== 'forensics'), ...rows.filter((r) => r.key === 'forensics')];
}
