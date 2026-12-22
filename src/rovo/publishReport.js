// Rovo / MCP action `publish-audit-report`: publishes the latest Ghostline audit of a project as a
// Confluence "Fix quality report" page (created, or updated in place if today's page exists).
import { assertProjectReviewer, confluenceStatus, listSpaces, publishReport } from '../confluence/publish.js';

const MAX_SPACE_CHOICES = 20;

export const PUBLISH_ACTION_KEY = 'publish-audit-report';

/**
 * Lists the spaces the caller can publish into, for the agent to offer when no spaceKey was given.
 * Nothing is published: the report holds ticket summaries and assignee names, and a space's viewers
 * may not be able to browse the Jira project, so the user must pick the space.
 */
async function askForSpace(projectKey) {
  let spaces = [];
  let listError = null;
  try {
    const listed = await listSpaces();
    spaces = listed.spaces.filter((s) => s.canCreatePage !== false);
  } catch (err) {
    listError = err?.message || 'Could not list Confluence spaces.';
  }
  const choices = spaces
    .sort((a, b) => Number(b.canCreatePage === true) - Number(a.canCreatePage === true))
    .slice(0, MAX_SPACE_CHOICES)
    .map((s) => ({ key: s.key, name: s.name, type: s.mine ? 'your personal space' : s.type, verifiedWritable: s.canCreatePage === true }));
  return {
    projectKey,
    published: false,
    needsSpaceKey: true,
    spaces: choices,
    message: listError
      ? `Nothing was published. Ask the user which Confluence space key to publish into, then call publish-audit-report again with spaceKey. (${listError})`
      : choices.length
        ? 'Nothing was published yet. Ask the user which of these Confluence spaces to publish the report into (everyone who can view ' +
          'that space will see the work item summaries and assignee names), then call publish-audit-report again with that spaceKey.'
        : 'Nothing was published: the user cannot create pages in any Confluence space Ghostline can see. Ask them for a space key, or for "Add page" permission from a space admin.',
  };
}

/** @returns {Promise<object>} compact JSON for the agent; throws Error with a user-facing message. */
export async function publishAuditReport(payload = {}) {
  const projectKey = String(payload?.projectKey ?? payload?.context?.jira?.projectKey ?? '').trim().toUpperCase();
  if (!projectKey) throw new Error('Provide a Jira project key such as FAC.');
  // The manifest ships Jira-only: say so as an error instead of asking the user for a space key.
  const status = await confluenceStatus();
  if (!status.enabled) return { error: 'Confluence publishing is not enabled on this Jira-only install. Share the get-audit-report summary and links instead.' };
  await assertProjectReviewer(projectKey);
  const spaceKey = String(payload?.spaceKey ?? '').trim() || null;
  if (!spaceKey) return askForSpace(projectKey);
  const parentId = payload?.parentId != null && String(payload.parentId).trim() ? String(payload.parentId).trim() : null;
  // Rovo gives no browser time zone, so the page's "day" and times are UTC (the footer says so).
  const r = await publishReport({ projectKey, spaceKey, parentId });
  return {
    projectKey,
    published: true,
    url: r.url,
    pageId: r.pageId,
    title: r.title,
    spaceKey: r.spaceKey,
    action: r.created ? 'created' : 'updated',
    version: r.version,
    message: `${r.created ? 'Published' : 'Updated'} "${r.title}" in Confluence space ${r.spaceName || r.spaceKey}${r.url ? `: ${r.url}` : '.'}`,
  };
}
