// Idempotency records for the panel's after-photo upload (resolver `uploadAfterPhoto`).
//
// Key
//   upload:<issueKey> -> { entries: [{ id, state:'pending'|'done', token?, attachmentId?, queued?, queueError?, at }] }
//
// The panel sends one `uploadId` per captured photo and reuses it on "Try again", so a reply lost on
// a flaky mobile link never attaches the same photo twice nor queues a second verification.
// Entries expire by timestamp (UPLOAD_RECORD_TTL_MS) and the list is bounded (MAX_UPLOAD_RECORDS), so
// one small value per work item is all this ever stores.
import { kvs } from '@forge/kvs';

/** A 'pending' marker younger than this means the first call is still running (resolver budget 25 s). */
export const UPLOAD_PENDING_MS = 25 * 1000;
/** How long a finished upload is remembered for retries. */
export const UPLOAD_RECORD_TTL_MS = 60 * 60 * 1000;
/** Most upload records kept per work item (oldest dropped first). */
export const MAX_UPLOAD_RECORDS = 20;
/** crypto.randomUUID() output, or any similar filename- and KVS-safe token. */
export const UPLOAD_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

const uploadKey = (issueKey) => `upload:${issueKey}`;

const ageMs = (entry, now) => {
  const at = Date.parse(entry?.at ?? '');
  return Number.isFinite(at) ? now - at : Infinity;
};

function live(entries, now) {
  return (Array.isArray(entries) ? entries : []).filter(
    (e) => e && typeof e.id === 'string' && ageMs(e, now) < (e.state === 'pending' ? UPLOAD_PENDING_MS : UPLOAD_RECORD_TTL_MS),
  );
}

async function readEntries(issueKey, now) {
  const v = await kvs.get(uploadKey(issueKey));
  return live(v?.entries, now);
}

/** The unexpired record of one upload, or null. A stale 'pending' marker counts as no record. */
export async function getUploadRecord(issueKey, uploadId, now = Date.now()) {
  if (!issueKey || !uploadId) return null;
  return (await readEntries(issueKey, now)).find((e) => e.id === uploadId) ?? null;
}

/** Store (replace) the record of one upload; prunes expired entries and keeps the newest MAX_UPLOAD_RECORDS. */
export async function putUploadRecord(issueKey, uploadId, record, now = Date.now()) {
  const entry = { ...record, id: uploadId, at: record?.at || new Date(now).toISOString() };
  const entries = (await readEntries(issueKey, now)).filter((e) => e.id !== uploadId);
  entries.push(entry);
  await kvs.set(uploadKey(issueKey), { entries: entries.slice(-MAX_UPLOAD_RECORDS) });
  return entry;
}

/** Forget one upload (e.g. its upload failed, so a retry may start at once). */
export async function deleteUploadRecord(issueKey, uploadId, now = Date.now()) {
  const all = await readEntries(issueKey, now);
  const entries = all.filter((e) => e.id !== uploadId);
  if (entries.length === all.length) return;
  if (entries.length) await kvs.set(uploadKey(issueKey), { entries });
  else await kvs.delete(uploadKey(issueKey));
}
