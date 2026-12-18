// Live-check work items (tools/live-check, label LIVECHECK_LABEL) are real work items on the demo site
// that exist only to test a deployment. Verification and the Done gate treat them like any other
// item (the tool needs that), but nothing people browse may show them: these helpers keep them out
// of JQL scans and out of code paths that already hold the issue's `labels` field.
import { LIVECHECK_LABEL, NOT_LIVECHECK_JQL } from '../contracts.js';

export { LIVECHECK_LABEL, NOT_LIVECHECK_JQL };

/** True when a label list (strings or {name}) carries the live-check label. Pure. */
export function hasLivecheckLabel(labels) {
  if (!Array.isArray(labels)) return false;
  return labels.some((l) => String(typeof l === 'string' ? l : (l?.name ?? '')).trim().toLowerCase() === LIVECHECK_LABEL);
}

/** True when a Jira issue (fetched with the `labels` field) is a live-check work item. Pure. */
export function isLivecheckIssue(issue) {
  return hasLivecheckLabel(issue?.fields?.labels);
}

/**
 * Adds the live-check exclusion to a JQL query, before its ORDER BY. A filter that contains an OR
 * (outside quotes) is parenthesised first so the exclusion applies to all of it. Pure.
 */
export function excludeLivecheck(jql) {
  const text = String(jql ?? '').trim();
  const m = text.match(/^(.*?)((?:^|\s+)ORDER\s+BY\s+.*)?$/is);
  const where = (m?.[1] ?? '').trim();
  const order = m?.[2] ? ` ${m[2].trim()}` : '';
  if (!where) return `${NOT_LIVECHECK_JQL}${order}`;
  const scoped = /\bOR\b/i.test(where.replace(/"[^"]*"/g, '""')) ? `(${where})` : where;
  return `${scoped} AND ${NOT_LIVECHECK_JQL}${order}`;
}
