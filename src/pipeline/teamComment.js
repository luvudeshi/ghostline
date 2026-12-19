// Comments Ghostline writes for the team, not for the person who reported the problem (#73, #279).
//
// On a Jira Service Management request a plain comment is public: the requester reads it in the portal.
// Ghostline's comments carry certainty figures, flags about a reused photo, a reviewer's note and the
// keys of other work items. None of that is written for a requester, so on a service project they are
// internal notes. The one comment that is written for the requester is the short reply on a pass
// (jobs/effects.js, buildRequesterReply), which stays a plain addComment.
//
// The rule, the same everywhere:
//   - software and business projects: the addComment call is unchanged (no options);
//   - a service project: an internal note;
//   - the project type can't be read: an internal note. A hidden comment can be made public by an
//     agent; a published one can't be taken back.
import { addComment, getIssue } from './jira.js';

/** Jira's project type for Jira Service Management projects (`fields.project.projectTypeKey`). */
export const SERVICE_PROJECT_TYPE = 'service_desk';

const errMsg = (e) => (e && e.message ? e.message : String(e));

/**
 * Is this issue object a Jira Service Management request? true | false | null (it does not say: the
 * project field was not read, or carries no type).
 */
export function serviceProjectOf(issue) {
  const type = issue?.fields?.project?.projectTypeKey;
  return typeof type === 'string' && type ? type === SERVICE_PROJECT_TYPE : null;
}

/**
 * Is this work item a Jira Service Management request? true | false | null (could not tell).
 * One read of the project field. Never throws.
 */
export async function isServiceRequest(issueKey) {
  try {
    return serviceProjectOf(await getIssue(issueKey, ['project']));
  } catch (e) {
    console.warn(`[ghostline] could not read the project type of ${issueKey}: ${errMsg(e)}`);
    return null;
  }
}

/**
 * Posts a comment meant for the team. `issue` is the work item if the caller already holds it with its
 * project field: its type is used and nothing is read. Without it (or without a type on it) the project
 * field is read once. Rejects like addComment when Jira refuses the comment.
 */
export async function addTeamComment(issueKey, adfDoc, { issue = null } = {}) {
  let service = serviceProjectOf(issue);
  if (service === null) service = await isServiceRequest(issueKey);
  // Unchanged call on software and business projects; an internal note on a service project or an unknown one.
  return service === false ? addComment(issueKey, adfDoc) : addComment(issueKey, adfDoc, { internal: true });
}
