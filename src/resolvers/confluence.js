// Audit page resolver functions for publishing the audit to Confluence. Registered onto the audit
// resolver by src/resolvers/audit.js via registerConfluence(resolver). Errors become `{ error }`.
import { safe } from './panel.js';
import { assertProjectReviewer, confluenceStatus, listSpaces, publishReport } from '../confluence/publish.js';

export async function handleListConfluenceSpaces(req) {
  await assertProjectReviewer(req?.payload?.projectKey);
  const { spaces, base, truncated } = await listSpaces();
  // Hide spaces we know are read-only; unchecked ones (canCreatePage: null) stay, flagged in the UI.
  const writable = spaces.filter((s) => s.canCreatePage !== false);
  const mine = writable.find((s) => s.mine && s.canCreatePage === true);
  return {
    spaces: writable.map(({ id, key, name, type, canCreatePage, mine: isMine }) => ({ id, key, name, type, canCreatePage, mine: Boolean(isMine) })),
    // Default to the caller's own personal space (least exposure), else the first space known to be writable.
    defaultSpaceKey: (mine ?? writable.find((s) => s.canCreatePage === true))?.key ?? null,
    truncated: Boolean(truncated),
    site: base || null,
  };
}

/** `{ enabled, reason? }`: whether the audit page should offer "Publish to Confluence" at all. */
export async function handleGetConfluenceStatus() {
  return confluenceStatus();
}

export async function handlePublishReport(req) {
  const { projectKey, spaceKey, parentId, timeZone } = req?.payload ?? {};
  return publishReport({ projectKey, spaceKey: spaceKey || null, parentId: parentId || null, timeZone: timeZone || null });
}

/** Adds `listConfluenceSpaces`, `publishReport` and `getConfluenceStatus` to a @forge/resolver instance. */
export function registerConfluence(resolver) {
  resolver.define('listConfluenceSpaces', safe('listConfluenceSpaces', handleListConfluenceSpaces));
  resolver.define('publishReport', safe('publishReport', handlePublishReport));
  resolver.define('getConfluenceStatus', safe('getConfluenceStatus', handleGetConfluenceStatus));
  return resolver;
}
