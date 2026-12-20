// Who captured an after photo in the Ghostline panel (#338).
//
// The panel uploads the after photo as the app (pipeline/attachments.js uploadAttachment), so Jira
// records the app, never the person, as the attachment's author. "Whoever took the after photo can't
// review it" (resolvers/audit.js applyReview) reads that author, so for a panel capture it had nobody
// to compare the reviewer with.
//
// This keeps one record per captured photo in Forge KVS, which only the app can read or write:
//
//   capturer:<ISSUEKEY>:<filename> -> { by: <accountId>, at }
//
// It is an account ID, so it is one of the places privacy/personalData.js reports to Atlassian and
// erases when the account is closed. It is removed with the work item (triggers/issueDeleted.js) and
// never copied into the `ghostline` issue property.
//
// The key is the photo's filename, which the panel resolver chooses before it uploads. The record is
// written first, so a photo never lands without one: a failed write stops the upload. Jira cannot
// rename an attachment, and one a user attaches again under the same name has that user as its author.
import { kvs } from '@forge/kvs';

export const CAPTURER_PREFIX = 'capturer:';

/** Key prefix of every capture record of one work item (for cleanup when it is deleted). */
export const capturerPrefix = (issueKey) => `${CAPTURER_PREFIX}${String(issueKey).toUpperCase()}:`;

/** The filename as a KVS-safe key part. The panel's own filenames pass through unchanged. */
const filePart = (filename) => String(filename ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '_').slice(0, 200);

const capturerKey = (issueKey, filename) => `${capturerPrefix(issueKey)}${filePart(filename)}`;

const account = (accountId) => (typeof accountId === 'string' ? accountId.trim() : '');

/**
 * Records that `accountId` is capturing the after photo that will be attached as `filename`.
 * Call it before the upload and let it throw: the photo must not land without its record.
 * Nothing is recorded without an account (nobody could be refused later) or without a filename.
 * @returns {Promise<boolean>} whether a record was written
 */
export async function recordCapturer(issueKey, filename, accountId) {
  const by = account(accountId);
  if (!issueKey || !filePart(filename) || !by) return false;
  await kvs.set(capturerKey(issueKey, filename), { by, at: new Date().toISOString() });
  return true;
}

/**
 * True when `accountId` captured the photo attached to `issueKey` as `filename` in the panel.
 * False when there is no record (the photo was not captured in the panel, or the capturer's account
 * was closed and erased) or it names someone else.
 * A KVS failure throws: the caller is deciding whether to let a review through.
 */
export async function wasCapturedBy(issueKey, filename, accountId) {
  const who = account(accountId);
  if (!issueKey || !filePart(filename) || !who) return false;
  const rec = await kvs.get(capturerKey(issueKey, filename));
  return typeof rec?.by === 'string' && rec.by === who;
}
