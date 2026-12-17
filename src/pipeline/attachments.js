/**
 * Jira attachment helpers: filtering, before/after classification (pure), download and upload.
 * Network traffic goes through `requestJiraRaw` in jira.js so tests can mock one module.
 */
import { requestJiraRaw, route, ensureJiraOk } from './jira.js';

export const EVIDENCE_PREFIX = 'ghostline-evidence-';
export const AFTER_PREFIX = 'ghostline-after-';

// Only formats the server can decode (image.js: JPEG / PNG). A HEIC, HEIF or WebP attachment would be
// picked as the BEFORE or AFTER photo and then fail every baseline / verify attempt, leaving the work
// item stuck; skipping it lets a JPEG/PNG attached alongside (or later) be used instead. The panel
// converts camera captures to JPEG in the browser, so it never uploads these formats itself.
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png']);
const IMAGE_EXTENSIONS = /\.(jpe?g|png)$/i;
/** Photos uploaded this close to issue creation (or by the same person this close together) are "before" shots. */
const BEFORE_WINDOW_MS = 15 * 60 * 1000;

/**
 * @typedef {Object} AttachmentMeta
 * @property {string} id
 * @property {string} filename
 * @property {string} mimeType
 * @property {number} size
 * @property {string} created
 * @property {string|null} authorAccountId
 */

const lower = (s) => String(s ?? '').toLowerCase();

/** True for image attachments Ghostline can reason about (never our own evidence cards). */
export function isImage(att) {
  if (!att) return false;
  const filename = lower(att.filename);
  if (filename.startsWith(EVIDENCE_PREFIX)) return false;
  const mime = lower(att.mimeType).split(';')[0].trim();
  if (IMAGE_MIME_TYPES.has(mime)) return true;
  // Some mobile uploads arrive as application/octet-stream; fall back to the extension.
  return (mime === '' || mime === 'application/octet-stream' || mime === 'binary/octet-stream') && IMAGE_EXTENSIONS.test(filename);
}

/** @returns {AttachmentMeta} */
export function toMeta(att) {
  return {
    id: String(att?.id ?? ''),
    filename: String(att?.filename ?? ''),
    mimeType: String(att?.mimeType ?? ''),
    size: Number(att?.size ?? 0),
    created: att?.created ?? null,
    authorAccountId: att?.author?.accountId ?? att?.authorAccountId ?? null,
  };
}

/** Pure: image attachments of a Jira issue JSON (v3), as AttachmentMeta. */
export function listImageAttachments(issue) {
  const atts = issue?.fields?.attachment;
  if (!Array.isArray(atts)) return [];
  return atts.filter(isImage).map(toMeta);
}

/**
 * GET /rest/api/3/attachment/content/{id}. `redirect=false` asks Jira to stream the bytes itself
 * instead of 303-redirecting to the media CDN (a host outside the Forge product proxy); if a
 * redirect is still returned, requestJira follows it.
 */
export async function downloadAttachment(id) {
  const res = await requestJiraRaw(route`/rest/api/3/attachment/content/${String(id)}?redirect=${'false'}`, {
    redirect: 'follow',
    headers: { Accept: '*/*' },
  });
  await ensureJiraOk(res, `download attachment ${id}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Attachment ${id} is empty`);
  return buf;
}

/**
 * Serialises a multipart/form-data body. @forge/api's RequestInit only accepts
 * ArrayBuffer | string | URLSearchParams, so we let the platform's own Response encode the
 * FormData (same technique @forge/api uses for sendEmail) and send the bytes with the boundary.
 */
async function encodeMultipart(filename, buffer, mimeType) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
  const encoded = new Response(form);
  const contentType = encoded.headers.get('content-type');
  if (!contentType) throw new Error('Unable to build multipart body');
  const bytes = await encoded.arrayBuffer();
  return { contentType, body: bytes };
}

/** POST /rest/api/3/issue/{key}/attachments; returns the created attachment's meta. */
export async function uploadAttachment(issueKey, filename, buffer, mimeType = 'application/octet-stream') {
  if (!buffer || !buffer.length) throw new Error('Refusing to upload an empty attachment');
  const safeName = String(filename || 'ghostline-upload').replace(/[\\/:*?"<>|\r\n]+/g, '_');
  const { contentType, body } = await encodeMultipart(safeName, buffer, mimeType);
  const res = await requestJiraRaw(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: {
      'X-Atlassian-Token': 'no-check',
      'Content-Type': contentType,
      Accept: 'application/json',
    },
    body,
  });
  await ensureJiraOk(res, `upload ${safeName} to ${issueKey}`);
  const json = await res.json();
  const created = Array.isArray(json) ? json[0] : json;
  if (!created?.id) throw new Error(`Jira accepted the upload to ${issueKey} but returned no attachment id`);
  return toMeta(created);
}

// ---------------------------------------------------------------------------
// Before/after classification (pure)
// ---------------------------------------------------------------------------

const ts = (a) => {
  const t = Date.parse(a?.created ?? '');
  return Number.isFinite(t) ? t : 0;
};
const byCreatedAsc = (a, b) => ts(a) - ts(b) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
const earliest = (list) => [...list].sort(byCreatedAsc)[0] ?? null;
const latest = (list) => [...list].sort(byCreatedAsc).at(-1) ?? null;

// Whole-word hints only: "rafter_leak.jpg" or "aftercooler.jpg" are not AFTER photos.
const wordIn = (word) => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`);
const AFTER_WORD = wordIn('after');
const BEFORE_WORD = wordIn('before');
const hasAfterHint = (a) => AFTER_WORD.test(lower(a.filename));
const hasBeforeHint = (a) => BEFORE_WORD.test(lower(a.filename)) && !hasAfterHint(a);
const isGhostlineAfter = (a) => lower(a.filename).startsWith(AFTER_PREFIX);

/**
 * Picks the BEFORE (defect) and AFTER (proof-of-fix) photos of an issue.
 * Rules (docs/INTERNAL_API.md):
 *  - ghostline-evidence-* files are never candidates;
 *  - filename hints ("before"/"after") win over timing heuristics;
 *  - before: earliest by the reporter, else earliest within 15 min of creation, else earliest;
 *  - after: preferredAfterId, else latest ghostline-after-*, else latest image created after
 *    `before` that is not `before` (extra angles the before-author shot within 15 min of the
 *    before photo are treated as more "before" shots, not as the fix).
 * @returns {{before: AttachmentMeta|null, after: AttachmentMeta|null}}
 */
export function classifyPhotos({ attachments = [], reporterAccountId = null, issueCreated = null, preferredAfterId = null } = {}) {
  const images = (attachments ?? [])
    .map((a) => (a && 'author' in a ? toMeta(a) : a))
    .filter((a) => a && a.id && isImage(a));
  if (!images.length) return { before: null, after: null };

  // 1. Explicit after candidates.
  let explicitAfter = null;
  if (preferredAfterId !== null && preferredAfterId !== undefined) {
    explicitAfter = images.find((a) => String(a.id) === String(preferredAfterId)) ?? null;
  }
  if (!explicitAfter) explicitAfter = latest(images.filter(isGhostlineAfter));
  if (!explicitAfter) explicitAfter = latest(images.filter(hasAfterHint));

  // 2. Before: never an after-hinted image or the explicit after.
  const beforePool = images.filter((a) => !hasAfterHint(a) && (!explicitAfter || a.id !== explicitAfter.id));
  const created = Date.parse(issueCreated ?? '');
  let before =
    earliest(beforePool.filter(hasBeforeHint)) ??
    (reporterAccountId ? earliest(beforePool.filter((a) => a.authorAccountId === reporterAccountId)) : null) ??
    (Number.isFinite(created) ? earliest(beforePool.filter((a) => Math.abs(ts(a) - created) <= BEFORE_WINDOW_MS)) : null) ??
    earliest(beforePool);

  // 3. Fallback after: latest image created after `before`, excluding sibling before-shots.
  let after = explicitAfter;
  if (!after && before) {
    const candidates = images.filter(
      (a) =>
        a.id !== before.id &&
        !hasBeforeHint(a) &&
        ts(a) > ts(before) &&
        !(a.authorAccountId && a.authorAccountId === before.authorAccountId && ts(a) - ts(before) <= BEFORE_WINDOW_MS),
    );
    after = latest(candidates);
  }
  if (after && before && after.id === before.id) after = null;
  return { before: before ?? null, after: after ?? null };
}
