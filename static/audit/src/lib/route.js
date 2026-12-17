/**
 * The audit page's route: which project, person, verdict filter and tab are showing, as query parameters.
 * The dashboard gadget deep-links here with router.open({ target: 'module', moduleKey: 'ghostline-audit',
 * path: '/?project=FAC&assignee=Marco%20Ruiz&status=broken' }) (static/gadget/src/nav.js).
 *
 *   project   Jira project key                      ?project=FAC
 *   assignee  "Closed by" filter (display name)     &assignee=Marco%20Ruiz
 *   status    verdict filter (friendly words)        &status=broken | review | verified | flagged | reused | came-back | not-checked
 *   tab       review | calibration (audit is the default and is left out)
 *
 * Forge Custom UI: view.createHistory() gives a history whose location is the page's own route; the full Jira
 * URL (view.getContext().extension.location) is the fallback. Outside Jira (unit tests, a plain browser) neither
 * exists and the route is read from and written to window.history.
 */
import { view } from '@forge/bridge';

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
const PROJECT_RE = /^[A-Z][A-Z0-9_]{0,19}$/;

/** {project, assignee, status, tab} from a query string ("?a=b" or "a=b"). Unknown or bad values are dropped. */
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

const searchOf = (loc) => (typeof loc?.search === 'string' ? loc.search : '');

/** window.history stand-in with the shape of Forge's history (location, push, replace, listen). */
function windowHistory() {
  const loc = () => ({ pathname: window.location.pathname, search: window.location.search, hash: window.location.hash });
  const to = (path) => (typeof path === 'string' ? path : `${path?.pathname || window.location.pathname}${path?.search || ''}`);
  const listeners = new Set();
  window.addEventListener('popstate', () => listeners.forEach((fn) => fn(loc(), 'POP')));
  return {
    get location() {
      return loc();
    },
    push: (path) => window.history.pushState(null, '', to(path)),
    replace: (path) => window.history.replaceState(null, '', to(path)),
    listen: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * Opens the page's history. Resolves to { initialSearch, push(search), replace(search), listen(fn(search)) }.
 * push/replace write only when the route changes. Never rejects: without a history the route is read once.
 */
export async function openRouteHistory() {
  let history = null;
  try {
    if (typeof view?.createHistory === 'function') history = await view.createHistory();
  } catch {
    history = null;
  }
  const fromForge = !!history;
  if (!history && typeof window !== 'undefined' && window.history?.pushState) history = windowHistory();

  let initialSearch = searchOf(history?.location);
  if (!hasRoute(initialSearch)) {
    // Fallback: the full Jira URL of the global page, which carries the route's query when the history does not.
    try {
      const ctx = await view.getContext();
      const where = ctx?.extension?.location;
      if (typeof where === 'string' && where.includes('?')) initialSearch = new URL(where, 'https://jira.invalid').search;
    } catch {
      /* not inside Atlassian */
    }
  }

  const current = () => searchOf(history?.location);
  const write = (method) => (search) => {
    if (!history || search === current()) return;
    try {
      const pathname = history.location?.pathname || '/';
      history[method](fromForge ? { pathname, search } : `${pathname}${search}`);
    } catch {
      /* the host refused the route: the page still works, it just isn't linkable */
    }
  };
  return {
    initialSearch,
    push: write('push'),
    replace: write('replace'),
    listen: (fn) => {
      if (!history?.listen) return () => {};
      try {
        const off = history.listen((location) => fn(searchOf(location?.location || location)));
        return typeof off === 'function' ? off : () => {};
      } catch {
        return () => {};
      }
    },
  };
}
