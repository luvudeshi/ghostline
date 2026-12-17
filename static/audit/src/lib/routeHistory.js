/**
 * The audit page's history (see route.js for the route itself).
 * Forge Custom UI: view.createHistory() gives a history whose location is the page's own route; the full Jira
 * URL (view.getContext().extension.location) is the fallback. Outside Jira (a plain browser) neither exists and
 * the route is read from and written to window.history.
 */
import { view } from '@forge/bridge';
import { hasRoute } from './route.js';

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
