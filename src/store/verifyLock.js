// Verify enqueue lock: one queued verification per work item + AFTER photo at a time (#327 follow-up).
//
// Every way to start a live verification first checks that no verify job is already running (the job
// record in KVS), then queues one. Two requests within about a second (a double click, two tabs, the
// panel and a Done transition) could both pass that check before either wrote its job record, and the
// paid model check then ran twice. The check-then-queue step now holds a short KVS lock, keyed by the
// work item and the AFTER photo:
//
//   - taken just before the queue push (panel queueVerify, the Done-transition trigger), with
//     FAIL_IF_EXISTS and a TTL, exactly like the root-cause create lock (panelRootCause.js);
//   - its token travels in the queue payload, and the verify consumer releases it when the job
//     finishes, whatever the outcome; the queue path releases it when the push fails;
//   - a request that finds it held is answered like "a verify job is already running".
//
// It never blocks a verification on its own account: when KVS cannot be read or written the request
// goes ahead without a lock (the job record check still applies), and a lock nobody released expires
// (VERIFY_LOCK_MS). A job that outlives the lock is still seen through its job record.
import { kvs } from '@forge/kvs';

/** How long a verify enqueue lock counts at most (KVS TTL). The job record covers a longer job. */
export const VERIFY_LOCK_MS = 300 * 1000;
/** A lock is left to expire, rather than deleted, when less than this is left on it. */
export const VERIFY_LOCK_RELEASE_MARGIN_MS = 5 * 1000;

const LOCK_TTL = { value: VERIFY_LOCK_MS / 1000, unit: 'SECONDS' };
const safePart = (v) => String(v ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);

/** KVS key of the lock for a work item and AFTER photo (no photo id: the newest one). */
export const verifyLockKey = (issueKey, afterId) =>
  `lock:verify:${safePart(String(issueKey ?? '').toUpperCase())}:${afterId == null || afterId === '' ? 'latest' : safePart(afterId)}`;

const time = (v) => {
  const t = Date.parse(v ?? '');
  return Number.isFinite(t) ? t : null;
};
const newToken = () =>
  typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const lockUntil = (held) => time(held?.until) ?? (time(held?.at) ?? 0) + VERIFY_LOCK_MS;
const lockLive = (held) => Boolean(held?.token) && Date.now() < lockUntil(held);
const fresh = () => {
  const now = Date.now();
  return { token: newToken(), at: new Date(now).toISOString(), until: new Date(now + VERIFY_LOCK_MS).toISOString() };
};

/**
 * Takes the verify lock of a work item + AFTER photo.
 * -> `{ held: true }` when another request holds it (answer "already running");
 *    `{ held: false, lock }` when taken (hand `lock` to enqueueVerify, or to releaseVerifyLock);
 *    `{ held: false, lock: null }` when KVS could not be used (go ahead without a lock).
 * An expired lock KVS has not purged yet is taken over with one atomic swap (OVERRIDE, returnValue
 * PREVIOUS), as in takeCreateLock: of the requests racing for it only the one whose swap replaced the
 * expired value goes ahead.
 */
export async function takeVerifyLock(issueKey, afterId) {
  const key = verifyLockKey(issueKey, afterId);
  let readOk = true;
  const read = async () => {
    try {
      return await kvs.get(key);
    } catch {
      readOk = false;
      return null;
    }
  };
  if (lockLive(await read())) return { held: true };
  let mine = fresh();
  try {
    await kvs.set(key, mine, { keyPolicy: 'FAIL_IF_EXISTS', ttl: LOCK_TTL });
    return { held: false, lock: mine };
  } catch {
    // The key exists (just taken by another request, or expired and not purged yet), or KVS refused.
  }
  if (lockLive(await read())) return { held: true };
  if (!readOk) return { held: false, lock: null };
  mine = fresh();
  let previous;
  try {
    previous = await kvs.set(key, mine, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS', ttl: LOCK_TTL });
  } catch {
    return { held: false, lock: null };
  }
  return lockLive(previous?.value) ? { held: true } : { held: false, lock: mine };
}

/**
 * Lets go of a lock taken by takeVerifyLock, only while it is still this request's (token check), and
 * not when it is about to expire anyway (the delete could land just after a takeover). Never throws.
 */
export async function releaseVerifyLock(issueKey, afterId, mine) {
  if (!mine?.token) return;
  try {
    const key = verifyLockKey(issueKey, afterId);
    const held = await kvs.get(key);
    if (held?.token !== mine.token) return;
    if (Date.now() >= lockUntil(mine) - VERIFY_LOCK_RELEASE_MARGIN_MS) return;
    await kvs.delete(key);
  } catch (e) {
    console.warn(`[ghostline] verify lock of ${issueKey} not released (it expires on its own): ${e?.message || e}`);
  }
}
