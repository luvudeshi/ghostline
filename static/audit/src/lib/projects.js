/**
 * The project list stops at 500 (src/resolvers/audit.js handleListProjects), so a project named by a link,
 * remembered from the last visit or typed by hand can be missing from it. These helpers look it up by key.
 * Pure apart from the `find` they are given (unit-tested from the repo root).
 */

/** The list plus `project`, unless it is already there. */
export function withProject(list, project) {
  if (!project?.key || list.some((p) => p.key === project.key)) return list;
  return [...list, project];
}

/**
 * Looks up each wanted key the list does not have. Returns `{ projects, failed }`: the list with the found ones
 * added, and `failed[key]` with the reason for the others.
 */
export async function addMissingProjects(list, wanted, find) {
  let projects = list;
  const failed = {};
  for (const key of new Set(wanted.filter(Boolean))) {
    if (projects.some((p) => p.key === key)) continue;
    try {
      projects = withProject(projects, await find(key));
    } catch (e) {
      failed[key] = e?.message || `Project ${key} couldn't be opened.`;
    }
  }
  return { projects, failed };
}

/** What to tell someone whose link named a project the page could not open; null when it opened. */
export function linkNotice(linkKey, failed, shown) {
  const reason = linkKey && failed[linkKey];
  if (!reason) return null;
  return shown?.key ? `${reason} Showing ${shown.name || shown.key} (${shown.key}) instead.` : reason;
}
