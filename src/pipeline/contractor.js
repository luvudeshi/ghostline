// "Closed by": who did the work on a work item. Jira's assignee normally; a `ghostline-contractor-<slug>`
// label when the work item names an outside contractor instead (the sample data does: its work items
// are created by the app with no assignee, and the audit's per-contractor fix rate needs names).
export const CONTRACTOR_LABEL_PREFIX = 'ghostline-contractor-';

/** Display names for the contractor slugs Ghostline writes (others are title-cased from the slug). */
export const CONTRACTORS = Object.freeze({
  'northside-hvac': 'Northside HVAC Ltd',
  'brightline-facilities': 'Brightline Facilities',
  'apex-building-services': 'Apex Building Services',
});

/**
 * Sample case -> contractor slug. Spread so the audit has a clear worst contractor: Northside gets most of
 * the "still broken" history cases, the other two mostly real fixes.
 */
export const SAMPLE_CONTRACTORS = Object.freeze({
  'history-01': 'brightline-facilities',
  'history-02': 'brightline-facilities',
  'history-03': 'brightline-facilities',
  'history-04': 'northside-hvac',
  'history-05': 'northside-hvac',
  'history-06': 'northside-hvac',
  'history-07': 'brightline-facilities',
  'history-08': 'apex-building-services',
  'history-09': 'apex-building-services',
  'history-10': 'brightline-facilities',
  'history-11': 'apex-building-services',
  'history-12': 'apex-building-services',
  'history-13': 'northside-hvac',
  'history-14': 'northside-hvac',
  'history-15': 'northside-hvac',
  'history-16': 'apex-building-services',
  'live-01': 'brightline-facilities',
  'live-02': 'northside-hvac',
  'live-03': 'northside-hvac',
  'live-04': 'apex-building-services',
  'live-05': 'brightline-facilities',
  'live-06': 'northside-hvac',
  'live-07': 'apex-building-services',
  'live-08': 'northside-hvac',
});

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Label for a contractor slug, or null for an invalid slug. */
export function contractorLabel(slug) {
  const s = String(slug || '').toLowerCase();
  return SLUG_RE.test(s) ? `${CONTRACTOR_LABEL_PREFIX}${s}` : null;
}

/** Contractor display name from a work item's labels, or null. */
export function contractorFromLabels(labels = []) {
  const l = (labels || []).find((x) => typeof x === 'string' && x.toLowerCase().startsWith(CONTRACTOR_LABEL_PREFIX));
  if (!l) return null;
  const slug = l.slice(CONTRACTOR_LABEL_PREFIX.length).toLowerCase();
  if (!SLUG_RE.test(slug)) return null;
  return CONTRACTORS[slug] || slug.replace(/(^|-)([a-z0-9])/g, (_, sep, c) => `${sep ? ' ' : ''}${c.toUpperCase()}`);
}

/** Who closed the work item: the contractor label wins (it names the firm), else the assignee. */
export function closedBy(fields = {}) {
  return contractorFromLabels(fields?.labels) ?? fields?.assignee?.displayName ?? 'Unassigned';
}
