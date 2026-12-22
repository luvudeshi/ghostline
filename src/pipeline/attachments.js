/**
 * Jira attachment helpers: filtering, before/after classification (pure), download and upload.
 * Network traffic goes through `requestJiraRaw` in jira.js so tests can mock one module.
 */
import { requestJiraRaw, route, ensureJiraOk } from './jira.js';

export const EVIDENCE_PREFIX = 'ghostline-evidence-';
export const AFTER_PREFIX = 'ghostline-after-';

// Photo formats Ghostline accepts. JPEG / PNG are decoded on the server directly; HEIC / HEIF (iPhone
// default) and WebP cannot be decoded by jimp, so photoSource.js swaps them for Jira's server-rendered
// JPEG/PNG thumbnail (GET /rest/api/3/attachment/thumbnail/{id}) before any pixel work.
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence', 'image/webp']);
const IMAGE_EXTENSIONS = /\.(jpe?g|png|heic|heif|webp)$/i;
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
 * redirect is still returned, requestJira follows it. With `maxBytes`, a declared Content-Length
 * above it throws AttachmentTooLargeError before the body is read.
 * Callers that need pixels should use downloadAttachmentDecodable (photoSource.js) instead.
 */
export async function downloadAttachment(id, { maxBytes } = {}) {
  const res = await requestJiraRaw(route`/rest/api/3/attachment/content/${String(id)}?redirect=${'false'}`, {
    redirect: 'follow',
    headers: { Accept: '*/*' },
  });
  await ensureJiraOk(res, `download attachment ${id}`);
  if (Number(maxBytes) > 0) {
    const declared = Number(headerOf(res, 'content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) throw new AttachmentTooLargeError(id, declared, maxBytes);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Attachment ${id} is empty`);
  return buf;
}

/** Thrown by downloadAttachment when Content-Length exceeds `maxBytes` (the body is not read). */
export class AttachmentTooLargeError extends Error {
  constructor(id, bytes, maxBytes) {
    super(`Attachment ${id} is ${bytes} bytes (limit ${maxBytes})`);
    this.name = 'AttachmentTooLargeError';
    this.code = 'TOO_LARGE';
    this.bytes = bytes;
  }
}

const headerOf = (res, name) => {
  try {
    return res?.headers?.get?.(name) ?? null;
  } catch {
    return null;
  }
};

/** Per-request cap for the media id lookup: a hung Jira call must not hold up the verdict comment. */
export const MEDIA_ID_TIMEOUT_MS = 4000;
const MEDIA_ID = /\/file\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i;

/**
 * Resolve Jira's Media API file id for an attachment so ADF can render it inline.
 * Jira exposes the id only in the product-proxy redirect target. Both endpoints are tried because
 * some attachment types expose only a thumbnail redirect. This lookup is always best-effort.
 * @returns {Promise<string|null>}
 */
export async function getAttachmentMediaId(attachmentId) {
  const id = String(attachmentId ?? '');
  if (!id) return null;
  const paths = [
    route`/rest/api/3/attachment/content/${id}`,
    route`/rest/api/3/attachment/thumbnail/${id}`,
  ];
  for (const path of paths) {
    try {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('media id lookup timed out')), MEDIA_ID_TIMEOUT_MS);
      });
      const res = await Promise.race([requestJiraRaw(path, { redirect: 'manual' }), timeout]).finally(() => clearTimeout(timer));
      const match = MEDIA_ID.exec(String(headerOf(res, 'location') ?? ''));
      if (match) return match[1];
    } catch {
      // A missing media id only changes the comment to its text fallback.
    }
  }
  return null;
}

/**
 * GET /rest/api/3/attachment/thumbnail/{id}: Jira renders a JPEG/PNG preview of the attachment
 * (including HEIC/HEIF/WebP originals) scaled to fit `width` x `height`. `fallbackToDefault=false`
 * makes Jira answer 404 instead of a generic file-type icon, which must never be analysed as a photo.
 * Thumbnails carry no EXIF; read it from the original bytes (see photoSource.js).
 * @returns {Promise<{buffer:Buffer, mimeType:string}>}
 */
export async function downloadAttachmentThumbnail(id, { width = 1600, height = 1600 } = {}) {
  const w = String(Math.max(16, Math.round(Number(width) || 1600)));
  const h = String(Math.max(16, Math.round(Number(height) || 1600)));
  const res = await requestJiraRaw(
    route`/rest/api/3/attachment/thumbnail/${String(id)}?redirect=${'false'}&fallbackToDefault=${'false'}&width=${w}&height=${h}`,
    { redirect: 'follow', headers: { Accept: 'image/jpeg, image/png, image/*;q=0.8' } },
  );
  await ensureJiraOk(res, `download thumbnail ${id}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Thumbnail of attachment ${id} is empty`);
  const declared = String(headerOf(res, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
  const mimeType = declared.startsWith('image/') ? declared : buf[0] === 0x89 ? 'image/png' : 'image/jpeg';
  return { buffer: buf, mimeType };
}

/**
 * First `bytes` of an attachment via a Range request (Jira answers 206 with redirect=false). Used to
 * read EXIF from originals too large to download whole. If Jira ignores the Range header the
 * full body comes back and is truncated.
 */
export async function downloadAttachmentHead(id, bytes = 512 * 1024) {
  const n = Math.max(1024, Math.round(Number(bytes) || 512 * 1024));
  const res = await requestJiraRaw(route`/rest/api/3/attachment/content/${String(id)}?redirect=${'false'}`, {
    redirect: 'follow',
    headers: { Accept: '*/*', Range: `bytes=0-${n - 1}` },
  });
  await ensureJiraOk(res, `download head of attachment ${id}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length > n ? buf.subarray(0, n) : buf;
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
// Jira's name for an image pasted into an editor: image-20261220-101500.png (optionally -1, -2, ...).
const PASTED_IMAGE = /^image-\d{8}-\d{6}(-\d+)?\.(png|jpe?g)$/i;
const isPastedImage = (a) => PASTED_IMAGE.test(String(a.filename ?? ''));

/**
 * Picks the BEFORE (defect) and AFTER (proof-of-fix) photos of an issue.
 * Rules (docs/INTERNAL_API.md):
 *  - ghostline-evidence-* files are never candidates;
 *  - filename hints ("before"/"after") win over timing heuristics;
 *  - before: images pasted into the description (image-YYYYMMDD-HHMMSS.png) only when nothing else is left;
 *    then earliest by the reporter, else earliest within 15 min of creation, else earliest;
 *  - after: preferredAfterId, else latest ghostline-after-*, else latest image created after
 *    `before` that is not `before` (extra angles the before-author shot within 15 min of the
 *    before photo are treated as more "before" shots, not as the fix);
 *  - a panel capture (or a file named "after") against a newer photo added in Jira depends on the result
 *    it already has, given as `judgedAfter` (jobs/status.js judgedAfterOf):
 *      Not fixed, or rejected by a reviewer: the newest after photo wins, so a redo is checked;
 *      Verified: it keeps winning, so a stray attachment can't undo a good result;
 *      Needs review, or not checked yet: it keeps winning, so the photo doesn't change under the reviewer.
 *    A judged photo that is newer than the capture stands in for it, so an older capture never comes back.
 * @param {{id:string, rejected:boolean}|null} [args.judgedAfter]
 * @returns {{before: AttachmentMeta|null, after: AttachmentMeta|null}}
 */
export function classifyPhotos({ attachments = [], reporterAccountId = null, issueCreated = null, preferredAfterId = null, judgedAfter = null } = {}) {
  const images = (attachments ?? [])
    .map((a) => (a && 'author' in a ? toMeta(a) : a))
    .filter((a) => a && a.id && isImage(a));
  if (!images.length) return { before: null, after: null };

  // 1. Explicit after candidates.
  let explicitAfter = null;
  if (preferredAfterId !== null && preferredAfterId !== undefined) {
    explicitAfter = images.find((a) => String(a.id) === String(preferredAfterId)) ?? null;
  }
  const judged = judgedAfter?.id != null ? images.find((a) => String(a.id) === String(judgedAfter.id)) ?? null : null;
  if (!explicitAfter) {
    explicitAfter = latest(images.filter(isGhostlineAfter)) ?? latest(images.filter(hasAfterHint));
    if (explicitAfter && judged && byCreatedAsc(judged, explicitAfter) > 0) explicitAfter = judged;
    if (explicitAfter && judged && judgedAfter.rejected && explicitAfter.id === judged.id) {
      explicitAfter = latest(images.filter((a) => !hasBeforeHint(a) && ts(a) > ts(judged))) ?? judged;
    }
  }

  // 2. Before: never an after-hinted image or the explicit after. Images pasted into the description
  //    (Jira names them image-YYYYMMDD-HHMMSS.png) are usually screenshots, so a camera photo wins;
  //    a pasted image is still used when it is the only candidate.
  const allBefore = images.filter((a) => !hasAfterHint(a) && a.id !== explicitAfter?.id && !(explicitAfter && a.id === judged?.id));
  const camera = allBefore.filter((a) => !isPastedImage(a));
  const beforePool = camera.length ? camera : allBefore;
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
