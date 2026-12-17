// Audit page resolver functions for publishing the audit to Confluence. Registered onto the audit
// resolver by src/resolvers/audit.js via registerConfluence(resolver). Errors become `{ error }`.
import { safe } from './panel.js';
import { listSpaces, publishReport } from '../confluence/publish.js';

export async function handleListConfluenceSpaces() {
  const { spaces, base } = await listSpaces();
  const writable = spaces.filter((s) => s.canCreatePage !== false);
  return {
    spaces: writable.map(({ id, key, name, type, canCreatePage }) => ({ id, key, name, type, canCreatePage })),
    defaultSpaceKey: (writable.find((s) => s.canCreatePage === true) ?? writable[0])?.key ?? null,
    site: base || null,
  };
}

export async function handlePublishReport(req) {
  const { projectKey, spaceKey, parentId } = req?.payload ?? {};
  return publishReport({ projectKey, spaceKey: spaceKey || null, parentId: parentId || null });
}

/** Adds `listConfluenceSpaces` and `publishReport` to a @forge/resolver instance. */
export function registerConfluence(resolver) {
  resolver.define('listConfluenceSpaces', safe('listConfluenceSpaces', handleListConfluenceSpaces));
  resolver.define('publishReport', safe('publishReport', handlePublishReport));
  return resolver;
}
