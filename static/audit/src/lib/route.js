/**
 * The audit page's route: which project, person, verdict filter and tab are showing, as query parameters.
 * The dashboard gadget deep-links here with router.open({ target: 'module', moduleKey: 'ghostline-audit',
 * path: '/?project=FAC&assignee=Marco%20Ruiz&status=broken' }) (static/gadget/src/nav.js).
 *
 *   project   Jira project key                      ?project=FAC
 *   assignee  "Closed by" filter (display name)     &assignee=Marco%20Ruiz
 *   status    verdict filter (friendly words)        &status=broken | review | verified | flagged | reused | came-back | not-checked
 *   tab       review | calibration (audit is the default and is left out)
 *   days      period to preselect, 30 | 90 | 180 | 365   &days=90 (read on arrival, never written back)
 *
 * Pure (unit-tested from the repo root); reading and writing the page's history is in routeHistory.js.
 */

/** URL word <-> verdict filter id (see FILTERS in AuditTab.jsx). The first word is the one written. */
const STATUS_WORDS = {
  fail: ['broken', 'fail', 'still-broken'],
  uncertain: ['review', 'uncertain', 'needs-review'],
  pass: ['verified', 'pass'],
  flagged: ['flagged', 'photo-checks'],
  reused: ['reused'],
  recurring: ['came-back', 'recurring'],
  skipped: ['not-checked', 'skipped'],
};
const STATUS_IDS = new Map(Object.entries(STATUS_WORDS).flatMap(([id, words]) => words.map((w) => [w, id])));
const TABS = ['audit', 'review', 'calibration'];
const PERIODS = [30, 90, 180, 365]; // WINDOWS in report.js
const PROJECT_RE = /^[A-Z][A-Z0-9_]{0,19}$/;

/** {project, assignee, status, tab, days?} from a query string ("?a=b" or "a=b"). Unknown or bad values are dropped. */
export function parseRoute(search) {
  let params;
  try {
    params = new URLSearchParams(String(search || '').replace(/^[^?]*\?/, ''));
  } catch {
    return { project: null, assignee: null, status: 'all', tab: 'audit' };
  }
  const project = (params.get('project') || '').trim().toUpperCase();
  const assignee = (params.get('assignee') || '').trim().slice(0, 200);
  const status = STATUS_IDS.get((params.get('status') || '').trim().toLowerCase()) || 'all';
  const tab = (params.get('tab') || '').trim().toLowerCase();
  return {
    project: PROJECT_RE.test(project) ? project : null,
    assignee: assignee || null,
    status,
    tab: TABS.includes(tab) ? tab : 'audit',
    ...(PERIODS.includes(Number(params.get('days'))) ? { days: Number(params.get('days')) } : {}),
  };
}

/** The query string for a route ("?project=FAC&status=broken"); defaults are left out. */
export function buildSearch({ project, assignee, status, tab } = {}) {
  const params = new URLSearchParams();
  if (project) params.set('project', project);
  if (assignee) params.set('assignee', assignee);
  if (status && status !== 'all' && STATUS_WORDS[status]) params.set('status', STATUS_WORDS[status][0]);
  if (tab && tab !== 'audit' && TABS.includes(tab)) params.set('tab', tab);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** True if a query string carries any audit route parameter. */
export function hasRoute(search) {
  const r = parseRoute(search);
  return !!(r.project || r.assignee || r.status !== 'all' || r.tab !== 'audit');
}
