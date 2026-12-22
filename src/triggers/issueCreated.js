// Backup path for baselines (the panel is the primary path; Jira events can lag ~3 minutes).
// avi:jira:created:issue / avi:jira:created:attachment -> enqueue a baseline when the work item has
// a photo and no baseline exists yet (and none is already queued/running).
import { getIssue, getState } from '../pipeline/jira.js';
import { GATE_ALLOWED_STATUSES } from '../contracts.js';
import { listImageAttachments, classifyPhotos, isImage, EVIDENCE_PREFIX, AFTER_PREFIX } from '../pipeline/attachments.js';
import { getJob } from '../store/kvs.js';
import { enqueueBaseline } from '../jobs/enqueue.js';

const IN_FLIGHT_MS = 10 * 60 * 1000;

export function jobInFlight(job, now = Date.now()) {
  if (!job || !['queued', 'running'].includes(job.state)) return false;
  const at = Date.parse(job.at || '');
  return Number.isFinite(at) && now - at < IN_FLIGHT_MS;
}

/** Issue key or id referenced by a created:issue or created:attachment event. */
export function issueRefFromEvent(event) {
  const e = event || {};
  return e.issue?.key || e.issue?.id || e.attachment?.issueKey || e.attachment?.issueId || e.attachment?.issue?.key || e.attachment?.issue?.id || null;
}

/** Ghostline's own uploads never (re)start a baseline. */
function isOwnUpload(att) {
  const name = String(att?.fileName || att?.filename || '').toLowerCase();
  return name.startsWith(EVIDENCE_PREFIX) || name.startsWith(AFTER_PREFIX);
}

/**
 * The before photo that was read has been removed and another photo now takes its place (#503). A verified
 * or approved work item keeps its record, and the after photo already judged never counts as the new one.
 */
function beforeReplaced(state, issue) {
  if (GATE_ALLOWED_STATUSES.includes(state.status)) return false;
  const attachments = listImageAttachments(issue);
  if (attachments.some((a) => String(a.id) === String(state.baseline.before.attachmentId))) return false;
  const { before } = classifyPhotos({
    attachments,
    reporterAccountId: issue.fields?.reporter?.accountId ?? null,
    issueCreated: issue.fields?.created ?? null,
    preferredAfterId: state.verdict?.after?.attachmentId ?? null,
  });
  return Boolean(before);
}

/** @returns {Promise<{enqueued:boolean, reason:string, issueKey?:string}>} never throws */
export async function onIssueCreated(event) {
  try {
    const att = event?.attachment;
    if (att) {
      if (isOwnUpload(att)) return { enqueued: false, reason: 'own-upload' };
      const meta = { filename: att.fileName || att.filename, mimeType: att.mimeType };
      if (meta.mimeType && !isImage(meta)) return { enqueued: false, reason: 'not-an-image' };
    }
    const ref = issueRefFromEvent(event);
    if (!ref) return { enqueued: false, reason: 'no-issue' };

    const issue = await getIssue(ref, ['attachment', 'reporter', 'created', 'project']);
    if (!issue) return { enqueued: false, reason: 'issue-not-found' };
    const issueKey = issue.key || ref;
    if (!listImageAttachments(issue).length) return { enqueued: false, reason: 'no-images', issueKey };

    const [state, job] = await Promise.all([getState(issueKey), getJob(issueKey).catch(() => null)]);
    if (state?.baseline?.before?.attachmentId && !beforeReplaced(state, issue)) return { enqueued: false, reason: 'already-baselined', issueKey };
    if (jobInFlight(job)) return { enqueued: false, reason: 'job-in-flight', issueKey };

    await enqueueBaseline(issueKey);
    return { enqueued: true, reason: 'baseline-queued', issueKey };
  } catch (e) {
    console.error(`[ghostline] onIssueCreated failed: ${e?.message || e}`);
    return { enqueued: false, reason: `error: ${e?.message || e}` };
  }
}
