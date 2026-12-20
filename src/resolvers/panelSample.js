// "Use the sample after photo" in the issue panel: on an open sample work item made by "Load sample data"
// (static/audit, src/resolvers/sampleData.js), attach the bundled after photo as the app (so it has a
// different author than the before photo, like a technician's), post the case's resolution comment as the
// user, and start the verification. Lets someone trying Ghostline see a live verdict without a phone.
//
// Every check is the installer's own: handleSampleAttach only accepts a work item that carries the sample
// label AND is the one the installer recorded in KVS for its case, and needs Create attachments. This file
// only narrows it further to open ("live") cases and adds the verify step. Registered on the panel resolver
// from src/index.js (panel.js can't import this file: sampleData.js imports panel.js).
import { getIssue, getState as readState } from '../pipeline/jira.js';
import { getJob } from '../store/kvs.js';
import { caseIdFromLabels, handleSampleAttach, handleSampleComment, SAMPLE_LABEL } from './sampleData.js';
import {
  definePanelResolver,
  issueKeyFromContext,
  jobInFlight,
  NEEDS_EDITOR_TO_VERIFY,
  queueVerify,
  reviewerDecided,
  userHasPermissions,
  UserError,
} from './panel.js';

export const LIVE_CASE_RE = /^live-\d{1,3}$/;
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** The installer's upload name for a case's after photo (samplePlan.js sampleFilename), so both paths dedupe. */
export function sampleAfterFilename(caseId, mimeType = 'image/jpeg') {
  return `after-${caseId}.${MIME_EXT[String(mimeType).toLowerCase()] || 'jpg'}`;
}

/**
 * {base64, mimeType?, comment?} on the panel's work item -> {attachmentId, uploaded, queued, alreadyQueued?, commentWarning?}
 * Only for open sample work items (case live-NN); anything else is refused before any write.
 */
export async function handleSampleUseAfterPhoto(req) {
  const issueKey = issueKeyFromContext(req);
  const p = req?.payload ?? {};
  const mimeType = MIME_EXT[String(p.mimeType || 'image/jpeg').toLowerCase()] ? String(p.mimeType || 'image/jpeg').toLowerCase() : null;
  if (!mimeType) throw new UserError('The sample after photo must be a JPEG, PNG or WebP image.');

  const issue = await getIssue(issueKey, ['labels']);
  const labels = issue?.fields?.labels ?? [];
  const caseId = labels.includes(SAMPLE_LABEL) ? caseIdFromLabels(labels) : null;
  if (!caseId || !LIVE_CASE_RE.test(caseId)) {
    throw new UserError('Only the open work items from "Load sample data" have a sample after photo.');
  }

  // Sample label + the installer's KVS record + Create attachments, then upload as the app (asTechnician).
  const { attachment, uploaded } = await handleSampleAttach({
    payload: { issueKey, filename: sampleAfterFilename(caseId, mimeType), base64: p.base64, mimeType, asTechnician: true },
    context: req?.context,
  });
  const afterId = String(attachment?.id ?? '');
  if (!afterId) throw new UserError('Jira did not accept the sample after photo.');

  // The technician's resolution comment, as the user: verification reads it ("Matches the comment?") and
  // ignores app comments. Optional: without it the other two questions still decide.
  let commentWarning = null;
  const comment = typeof p.comment === 'string' ? p.comment.trim() : '';
  if (comment) {
    try {
      await handleSampleComment({ payload: { issueKey, text: comment }, context: req?.context });
    } catch (err) {
      commentWarning = err?.message ? String(err.message) : "The resolution comment wasn't posted. Add it on the work item.";
    }
  }

  const [job, state] = await Promise.all([getJob(issueKey).catch(() => null), readState(issueKey)]);
  if (jobInFlight(job) && job.kind === 'verify') return { attachmentId: afterId, uploaded, queued: true, alreadyQueued: true, commentWarning };
  if (reviewerDecided(state, afterId)) {
    throw new UserError('A reviewer already decided on the sample after photo. Capture a new after photo to verify the fix again.');
  }
  // Attaching needs only Create attachments; starting the check changes the work item, so it needs Edit
  // work items, as on every other way to verify. The panel's sample path (lib/samplePreset.js) waits for a
  // verdict on any answer with an attachment id, so this is an error, which the panel shows as it is.
  if (!(await userHasPermissions({ issueKey }, ['EDIT_ISSUES']))) throw new UserError(NEEDS_EDITOR_TO_VERIFY);
  const { alreadyQueued } = await queueVerify(issueKey, { afterAttachmentId: afterId });
  return { attachmentId: afterId, uploaded, queued: true, ...(alreadyQueued ? { alreadyQueued: true } : {}), commentWarning };
}

definePanelResolver('sampleUseAfterPhoto', handleSampleUseAfterPhoto);
