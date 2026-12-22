// Who can browse a project? Evidence goes to the Teamwork Graph with a workspace-wide principal,
// so it may only be published for projects that everyone on the site can already browse.
import { requestJiraRaw, route } from '../pipeline/jira.js';

/** Does a permission scheme's BROWSE_PROJECTS grant go to anyone or to every signed-in user? Pure. */
export function schemeBrowsableByAll(scheme) {
  return (scheme?.permissions ?? []).some((p) => {
    const h = p?.holder;
    return p?.permission === 'BROWSE_PROJECTS' && (h?.type === 'anyone' || (h?.type === 'applicationRole' && h.parameter == null));
  });
}

async function getJson(path) {
  const res = await requestJiraRaw(path, { headers: { Accept: 'application/json' } });
  return res?.ok ? res.json().catch(() => null) : null;
}

/**
 * True only when the project's permission scheme lets any signed-in user (or anyone) browse it.
 * Never cached: a scheme change must show on the next check (callers memoize within one run).
 * Fails closed: a missing key, a failed read or an unexpected answer is "no". Never throws.
 * shortcut: group, role and user grants count as restricted even when they cover everyone; widen if admins need that.
 */
export async function isProjectOpenToWorkspace(projectKey) {
  if (!projectKey) return false;
  let open = false;
  try {
    const link = await getJson(route`/rest/api/3/project/${projectKey}/permissionscheme`);
    if (link?.id != null) open = schemeBrowsableByAll(await getJson(route`/rest/api/3/permissionscheme/${String(link.id)}?expand=permissions`));
  } catch (e) {
    console.warn(`[ghostline] twg: could not read who can browse ${projectKey}: ${e?.message || e}`);
  }
  return open;
}
