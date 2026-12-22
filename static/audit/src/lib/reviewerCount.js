/**
 * The audit headline's words about its unsure work items (#503). An audited "Needs review" item is not always in
 * the review queue: its work item can have a result of its own, or have changed since the audit. So "need a
 * reviewer" is said only of the ones the queue really lists.
 *
 * `uncertainKeys`: the audited items marked Needs review. `count`: how many the headline counts.
 * `queue`: what the Review queue tab last loaded, `{ keys, more, scope }`, or null when it hasn't.
 * `scope` is the project it was loaded for ('' = every project); `more` = older items wait beyond the list.
 */
export function reviewerSentence({ count, uncertainKeys = [], queue = null, projectKey = null, active = false }) {
  const n = Number(count) || 0;
  if (n < 1) return null;
  const marked = `${n} more ${n === 1 ? 'is' : 'are'} marked Needs review.`;
  const known = queue && Array.isArray(queue.keys) && (!queue.scope || queue.scope === projectKey);
  if (active || !known || uncertainKeys.length !== n) return marked;
  const listed = new Set(queue.keys);
  const waiting = uncertainKeys.filter((k) => listed.has(k)).length;
  if (waiting === n) return `${n} more ${n === 1 ? 'needs' : 'need'} a reviewer.`;
  // The queue is cut: the rest may wait beyond what it lists.
  if (queue.more) return marked;
  const why = (one) => `usually because ${one ? 'the work item has its own result or has' : 'those work items have their own result or have'} changed since`;
  if (waiting === 0) return `${marked} ${n === 1 ? 'It is' : 'They are'} not in the review queue, ${why(n === 1)}.`;
  const rest = n - waiting;
  return `${marked} ${waiting} ${waiting === 1 ? 'is' : 'are'} in the review queue; the other ${rest === 1 ? 'one is' : `${rest} are`} not, ${why(rest === 1)}.`;
}
