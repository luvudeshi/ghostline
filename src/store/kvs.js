// Ghostline KVS store (@forge/kvs): perceptual-hash photo index + per-issue job status.
//
// Keys
//   hash:<projectKey>:<issueKey>:<attachmentId>  -> { projectKey, issueKey, attachmentId, role, dhash, status, at }
//   job:<issueKey>                               -> { kind, state, error?, at, stage?, partial?, startedAt? }
//   reclinks:<projectKey>                        -> { links: [{ issueKey, of, distance, method, at }], at }
//   once:<name>                                  -> { at }   (one-off markers, e.g. a run's recurrence sweep)
import { kvs, WhereConditions } from '@forge/kvs';

const PAGE_SIZE = 100;
const MAX_PAGES = 50; // hard cap: 5000 index entries per project scan

const hashPrefix = (projectKey) => `hash:${projectKey}:`;
const issueHashPrefix = (projectKey, issueKey) => `hash:${projectKey}:${issueKey}:`;
const hashKey = (projectKey, issueKey, attachmentId) => `hash:${projectKey}:${issueKey}:${attachmentId}`;
const jobKey = (issueKey) => `job:${issueKey}`;

/** Project key of an issue key ("FAC-12" -> "FAC"). */
export function projectOf(issueKey) {
  const s = String(issueKey || '');
  const i = s.lastIndexOf('-');
  return i > 0 ? s.slice(0, i) : s;
}

/**
 * Add/overwrite one photo in the project's hash index.
 * @param {{projectKey?:string, issueKey:string, attachmentId:string, role:'before'|'after', dhash:string, status:string}} entry
 */
export async function indexPhoto({ projectKey, issueKey, attachmentId, role, dhash, status, created }) {
  if (!issueKey || !attachmentId || !dhash) throw new Error('indexPhoto requires issueKey, attachmentId and dhash');
  const project = projectKey || projectOf(issueKey);
  const value = {
    projectKey: project,
    issueKey,
    attachmentId: String(attachmentId),
    role,
    dhash,
    status: status || null,
    at: new Date().toISOString(),
  };
  // Jira upload time of the photo: lets the reuse check tell the original from the copy.
  if (created) value.created = String(created);
  await kvs.set(hashKey(project, issueKey, attachmentId), value);
}

/** One indexed photo (or null): lets cheap indexers skip photos that are already hashed. */
export async function getIndexedPhoto(projectKey, issueKey, attachmentId) {
  if (!issueKey || attachmentId == null) return null;
  const v = await kvs.get(hashKey(projectKey || projectOf(issueKey), issueKey, String(attachmentId)));
  return v || null;
}

async function scanPrefix(prefix) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE_SIZE);
    if (cursor) q = q.cursor(cursor);
    const { results = [], nextCursor } = await q.getMany();
    for (const r of results) out.push(r);
    if (!nextCursor || results.length === 0) return out;
    cursor = nextCursor;
  }
  // Past the cap an arbitrary (lexicographic) tail of keys is missing from reuse/recurrence checks.
  console.warn(`[ghostline] KVS scan of ${prefix} stopped at ${out.length} entries (cap ${MAX_PAGES * PAGE_SIZE}); later entries are not checked`);
  return out;
}

/** All indexed photos of a project. */
export async function listPhotoIndex(projectKey) {
  if (!projectKey) return [];
  const rows = await scanPrefix(hashPrefix(projectKey));
  return rows
    .map((r) => r.value)
    .filter((v) => v && v.dhash)
    .map(({ issueKey, attachmentId, role, dhash, status, created }) => ({ issueKey, attachmentId, role, dhash, status, ...(created ? { created } : {}) }));
}

/** Every indexed photo of one work item: [{ issueKey, attachmentId, role, dhash, status, created? }]. */
export async function listIssuePhotoIndex(issueKey) {
  if (!issueKey) return [];
  const rows = await scanPrefix(issueHashPrefix(projectOf(issueKey), issueKey));
  return rows.map((r) => r.value).filter((v) => v && v.attachmentId != null);
}

/**
 * Drop one photo from the project's hash index (e.g. a sample's after photo that "Reset live samples"
 * deleted), so later reuse / recurrence checks never match a photo that no longer exists. Idempotent.
 */
export async function unindexPhoto({ projectKey, issueKey, attachmentId }) {
  if (!issueKey || attachmentId == null || attachmentId === '') throw new Error('unindexPhoto requires issueKey and attachmentId');
  await kvs.delete(hashKey(projectKey || projectOf(issueKey), issueKey, String(attachmentId)));
}

/**
 * Update the status stored on every indexed photo of one issue (e.g. after a reviewer override),
 * optionally only for one role. Returns the number of entries updated.
 */
export async function updateIssuePhotoStatus(issueKey, status, { role } = {}) {
  const project = projectOf(issueKey);
  const rows = await scanPrefix(issueHashPrefix(project, issueKey));
  let n = 0;
  for (const r of rows) {
    if (!r.value || (role && r.value.role !== role)) continue;
    await kvs.set(r.key, { ...r.value, status, at: new Date().toISOString() });
    n++;
  }
  return n;
}

// Recurrence links found by the retroactive sweep (and the open work items' existing links), per
// project, so the audit report's recurrence chains also show open work items that came back.
//   reclinks:<projectKey> -> { links: [{ issueKey, of, distance, method, at }], at }
const recurrenceLinksKey = (projectKey) => `reclinks:${projectKey}`;
export const MAX_RECURRENCE_LINKS = 500;

/** Recorded recurrence links of a project (newest last). */
export async function listRecurrenceLinks(projectKey) {
  if (!projectKey) return [];
  const v = await kvs.get(recurrenceLinksKey(projectKey));
  return Array.isArray(v?.links) ? v.links.filter((l) => l && l.issueKey && l.of) : [];
}

/** Merge links into the project's log (one entry per issueKey+of; the latest wins). */
export async function recordRecurrenceLinks(projectKey, links = []) {
  if (!projectKey || !links.length) return listRecurrenceLinks(projectKey);
  const byPair = new Map((await listRecurrenceLinks(projectKey)).map((l) => [`${l.issueKey}>${l.of}`, l]));
  const at = new Date().toISOString();
  for (const l of links) {
    if (!l?.issueKey || !l?.of || l.issueKey === l.of) continue;
    const k = `${l.issueKey}>${l.of}`;
    byPair.delete(k); // re-insert at the end
    byPair.set(k, {
      issueKey: String(l.issueKey),
      of: String(l.of),
      distance: Number.isFinite(Number(l.distance)) ? Number(l.distance) : null,
      method: l.method || null,
      at: l.at || at,
    });
  }
  const out = [...byPair.values()].slice(-MAX_RECURRENCE_LINKS);
  await kvs.set(recurrenceLinksKey(projectKey), { links: out, at });
  return out;
}

/** Drop every recurrence link to or from a (deleted) work item. Returns the number removed. */
export async function forgetRecurrenceLinks(projectKey, issueKey) {
  if (!projectKey || !issueKey) return 0;
  const links = await listRecurrenceLinks(projectKey);
  const kept = links.filter((l) => l.issueKey !== issueKey && l.of !== issueKey);
  if (kept.length === links.length) return 0;
  await kvs.set(recurrenceLinksKey(projectKey), { links: kept, at: new Date().toISOString() });
  return links.length - kept.length;
}

/**
 * Claim a one-off marker (e.g. "this audit run's recurrence sweep ran"). False when already claimed.
 * Atomic on the platform (keyPolicy FAIL_IF_EXISTS): of two concurrent callers only one gets true.
 */
export async function claimOnce(name) {
  const key = `once:${name}`;
  if (await kvs.get(key)) return false;
  try {
    await kvs.set(key, { at: new Date().toISOString() }, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    // Another caller claimed it between the read and the write.
    if (await kvs.get(key).catch(() => null)) return false;
    throw e;
  }
}

/**
 * Record job progress for an issue. Verify jobs also report the running `stage`
 * ('forensics'|'baseline'|'same-place'|'fixed'|'claim'|'deciding'), the answers known so far
 * (`partial`, e.g. { samePlace: 'yes', defectResolved: 'no', claimSupported: 'skipped' }) and
 * `startedAt` (when the job began, for the panel's timer).
 */
export async function setJob(issueKey, { kind, state, error, at, stage, partial, startedAt } = {}) {
  const value = { kind, state, at: at || new Date().toISOString() };
  if (error) value.error = String(error).slice(0, 500);
  if (typeof stage === 'string' && stage) value.stage = stage;
  if (partial && typeof partial === 'object') value.partial = partial;
  if (startedAt) value.startedAt = String(startedAt);
  await kvs.set(jobKey(issueKey), value);
  return value;
}

/** Latest job record for an issue, or null. */
export async function getJob(issueKey) {
  const v = await kvs.get(jobKey(issueKey));
  return v || null;
}

/** Forget an issue's job record (sample reset): the panel then shows no stale progress or error. */
export async function clearJob(issueKey) {
  if (!issueKey) return;
  await kvs.delete(jobKey(issueKey));
}
