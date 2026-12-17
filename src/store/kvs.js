// Ghostline KVS store (@forge/kvs): perceptual-hash photo index + per-issue job status.
//
// Keys
//   hash:<projectKey>:<issueKey>:<attachmentId>  -> { projectKey, issueKey, attachmentId, role, dhash, status, at }
//   job:<issueKey>                               -> { kind, state, error?, at, stage?, partial?, startedAt? }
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

async function scanPrefix(prefix) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE_SIZE);
    if (cursor) q = q.cursor(cursor);
    const { results = [], nextCursor } = await q.getMany();
    for (const r of results) out.push(r);
    if (!nextCursor || results.length === 0) break;
    cursor = nextCursor;
  }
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
