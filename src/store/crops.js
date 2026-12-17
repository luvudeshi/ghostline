// "What the AI saw": the two crops the verify step compared, kept small in KVS for the panel.
//
// Key
//   crops:<issueKey>:<afterAttachmentId> -> { before: CropImage, after: CropImage, createdAt }
//   CropImage = { b64 (JPEG), width, height, region: {x1,y1,x2,y2} | null }   region: analysed-image pixels
//   before.defectBox (optional): the reported defect, in the same pixel space as before.region
//
// A Forge KVS value is capped at 240 KiB: encodeCrops downsizes until the JSON value fits.
import { kvs } from '@forge/kvs';
import { normalize } from '../pipeline/image.js';

/** Hard cap for one KVS value (Forge limit 240 KiB), with headroom for keys and metadata. */
export const MAX_CROPS_BYTES = 232 * 1024;
/** Long edge and JPEG quality of the stored crops (they are thumbnails for a side panel). */
export const CROP_STORE_EDGE = 384;
export const CROP_STORE_QUALITY = 70;

export const cropsKey = (issueKey, afterAttachmentId) => `crops:${issueKey}:${afterAttachmentId}`;

function box(b) {
  if (!b) return null;
  const n = [b.x1, b.y1, b.x2, b.y2].map(Number);
  return n.every(Number.isFinite) ? { x1: n[0], y1: n[1], x2: n[2], y2: n[3] } : null;
}

/**
 * Re-encode the compared crops as small JPEGs whose JSON value stays under `maxBytes`, shrinking
 * edge and quality step by step. Throws when even the smallest attempt does not fit.
 * @param {{before:{buffer:Buffer,region?:object}, after:{buffer:Buffer,region?:object}}} crops
 */
export async function encodeCrops(crops, { maxEdge = CROP_STORE_EDGE, quality = CROP_STORE_QUALITY, maxBytes = MAX_CROPS_BYTES, now = new Date() } = {}) {
  if (!crops?.before?.buffer || !crops?.after?.buffer) throw new Error('encodeCrops needs both crops');
  let edge = maxEdge;
  let q = quality;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [b, a] = await Promise.all([normalize(crops.before.buffer, { maxEdge: edge, quality: q }), normalize(crops.after.buffer, { maxEdge: edge, quality: q })]);
    const value = {
      before: {
        b64: Buffer.from(b.buffer).toString('base64'),
        width: b.width,
        height: b.height,
        region: box(crops.before.region),
        ...(box(crops.before.defectBox) ? { defectBox: box(crops.before.defectBox) } : {}),
      },
      after: { b64: Buffer.from(a.buffer).toString('base64'), width: a.width, height: a.height, region: box(crops.after.region) },
      createdAt: now.toISOString(),
    };
    if (Buffer.byteLength(JSON.stringify(value)) <= maxBytes) return value;
    edge = Math.max(64, Math.round(edge * 0.75));
    q = Math.max(40, q - 10);
  }
  throw new Error('crops do not fit in a KVS value');
}

/** Encode and store the compared crops of one AFTER photo. Returns the stored value. */
export async function saveCrops(issueKey, afterAttachmentId, crops, opts) {
  if (!issueKey || afterAttachmentId == null || afterAttachmentId === '') throw new Error('saveCrops requires issueKey and afterAttachmentId');
  const value = await encodeCrops(crops, opts);
  await kvs.set(cropsKey(issueKey, String(afterAttachmentId)), value);
  return value;
}

/** Stored crops for an AFTER photo, or null. */
export async function getCrops(issueKey, afterAttachmentId) {
  if (!issueKey || afterAttachmentId == null || afterAttachmentId === '') return null;
  const v = await kvs.get(cropsKey(issueKey, String(afterAttachmentId)));
  return v && v.before?.b64 && v.after?.b64 ? v : null;
}
