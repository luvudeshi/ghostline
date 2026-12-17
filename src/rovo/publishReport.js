// Rovo / MCP action `publish-audit-report`: publishes the latest Ghostline audit of a project as a
// Confluence "Fix Quality Report" page (created, or updated in place if today's page exists).
import { publishReport } from '../confluence/publish.js';

export const PUBLISH_ACTION_KEY = 'publish-audit-report';

/** @returns {Promise<object>} compact JSON for the agent; throws Error with a user-facing message. */
export async function publishAuditReport(payload = {}) {
  const projectKey = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (!projectKey) throw new Error('Provide a Jira project key such as FAC.');
  const spaceKey = String(payload?.spaceKey ?? '').trim() || null;
  const parentId = payload?.parentId != null && String(payload.parentId).trim() ? String(payload.parentId).trim() : null;
  const r = await publishReport({ projectKey, spaceKey, parentId });
  return {
    projectKey,
    url: r.url,
    pageId: r.pageId,
    title: r.title,
    spaceKey: r.spaceKey,
    action: r.created ? 'created' : 'updated',
    version: r.version,
    message: `${r.created ? 'Published' : 'Updated'} "${r.title}" in Confluence space ${r.spaceName || r.spaceKey}${r.url ? `: ${r.url}` : '.'}`,
  };
}
