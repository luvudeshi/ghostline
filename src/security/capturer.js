// Who captured an after photo in the Ghostline panel (#338).
//
// The panel uploads the after photo as the app (pipeline/attachments.js uploadAttachment), so Jira
// records the app, never the person, as the attachment's author. Two rules read that author and so
// had nobody to compare with for a panel capture:
//   - "whoever took the after photo can't review it" (resolvers/audit.js applyReview);
//   - "the person whose fix is being checked can't add the exempt label" (validator/doneGate.js).
//
// This keeps one record per captured photo in Forge KVS, which only the app can read or write:
//
//   capturer:<issueId>:<filename> -> { by: <accountId>, at }
//
// It is an account ID, so it is one of the places privacy/personalData.js reports to Atlassian and
// erases when the account is closed. It is removed with the work item (triggers/issueDeleted.js) and
// never copied into the `ghostline` issue property.
//
// The work item's id, not its key: the key changes when a work item moves to another project and the
// id does not. The filename is the one the panel resolver chooses before it uploads. The record is
// written first, so a photo never lands without one: a failed write stops the upload. Jira cannot
// rename an attachment, and one a user attaches again under the same name has that user as its author.
//
// "Use the sample after photo" (resolvers/panelSample.js) is not a capture: that photo stands in for
// the sample technician's, so it gets no record and whoever clicked can still review it.
import { kvs } from '@forge/kvs';

export const CAPTURER_PREFIX = 'capturer:';

const ISSUE_ID_RE = /^\d{1,20}$/;
const idPart = (issueId) => {
  const id = String(issueId ?? '').trim();
  return ISSUE_ID_RE.test(id) ? id : '';
};

/** The filename as a KVS-safe key part. The panel's own filenames pass through unchanged. */
const filePart = (filename) => String(filename ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '_').slice(0, 200);

/** Key prefix of every capture record of one work item (for cleanup when it is deleted), or null without an id. */
export const capturerPrefix = (issueId) => (idPart(issueId) ? `${CAPTURER_PREFIX}${idPart(issueId)}:` : null);

const capturerKey = (issueId, filename) => (idPart(issueId) && filePart(filename) ? `${capturerPrefix(issueId)}${filePart(filename)}` : null);

const account = (accountId) => (typeof accountId === 'string' ? accountId.trim() : '');

/**
 * Records that `accountId` is capturing the after photo that will be attached to the work item with
 * id `issueId` as `filename`. Call it before the upload and let it throw: the photo must not land
 * without its record. Without a work item id or a filename it throws too.
 * Nothing is recorded without an account: nobody could be refused later.
 * @returns {Promise<boolean>} whether a record was written
 */
export async function recordCapturer(issueId, filename, accountId) {
  const by = account(accountId);
  if (!by) return false;
  const key = capturerKey(issueId, filename);
  if (!key) throw new Error('capture record: no work item id or filename');
  await kvs.set(key, { by, at: new Date().toISOString() });
  return true;
}

/**
 * The account that captured the photo attached to work item `issueId` as `filename` in the panel.
 * Null when there is no record: the photo was not captured in the panel, or the capturer's account
 * was closed and erased. A KVS failure throws.
 * @returns {Promise<string|null>}
 */
export async function capturerOf(issueId, filename) {
  const key = capturerKey(issueId, filename);
  if (!key) return null;
  const rec = await kvs.get(key);
  return typeof rec?.by === 'string' && rec.by ? rec.by : null;
}

/**
 * True when `accountId` captured that photo in the panel. A KVS failure throws: the caller is
 * deciding whether to let a review through.
 */
export async function wasCapturedBy(issueId, filename, accountId) {
  const who = account(accountId);
  if (!who) return false;
  return (await capturerOf(issueId, filename)) === who;
}
