// Audit page resolver functions for publishing the audit to Confluence. Registered onto the audit
// resolver by src/resolvers/audit.js via registerConfluence(resolver). Errors become `{ error }`.
import { safe, UserError } from './panel.js';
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

/**
 * `{ enabled, reason?, canPublish? }`: whether the audit page should offer "Publish to Confluence" at
 * all, and (with a projectKey) whether this caller may publish that project, so the button can be
 * disabled up front. Only a refusal means false; any other failure leaves it out and the server decides.
 */
export async function handleGetConfluenceStatus(req) {
  const status = await confluenceStatus();
  const projectKey = req?.payload?.projectKey;
  if (!status.enabled || !projectKey) return status;
  try {
    await assertProjectReviewer(projectKey);
    return { ...status, canPublish: true };
  } catch (e) {
    if (e instanceof UserError) return { ...status, canPublish: false };
    throw e;
  }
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
