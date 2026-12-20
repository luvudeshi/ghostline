/**
 * Decodable photo bytes for an attachment: the original when the server can decode it, else Jira's
 * server-rendered thumbnail (JPEG/PNG). Real phone photos need this: iPhones attach HEIC, some
 * Android apps WebP, and 48 MP originals blow the Forge memory / time budget.
 *
 * Kept separate from attachments.js so the download functions stay individually mockable.
 */
// Only the download functions are imported (and only touched when used), so tests that mock
// attachments.js with a bare { downloadAttachment } keep working on the happy path.
import { downloadAttachment, downloadAttachmentThumbnail, downloadAttachmentHead } from './attachments.js';

/** Originals above this are not downloaded whole; the thumbnail is used (EXIF from a Range read). */
export const MAX_ORIGINAL_BYTES = 15 * 1024 * 1024;
/**
 * Originals with more pixels than this (read from the JPEG/PNG header, before any decode) use the
 * thumbnail too: a 48 MP phone JPEG is often under MAX_ORIGINAL_BYTES but decodes to ~430 MB in jimp.
 */
export const MAX_ORIGINAL_PIXELS = 24_000_000;
/** Requested thumbnail bound; >= THRESHOLDS.MAX_IMAGE_EDGE so the analysed image is not upscaled. */
export const THUMBNAIL_EDGE = 1600;
/** Bytes read from the start of an oversized original for EXIF (JPEG APP1 / HEIC meta sit up front). */
const EXIF_HEAD_BYTES = 512 * 1024;

/**
 * Sniffs the container from magic bytes.
 * @returns {'jpeg'|'png'|'gif'|'bmp'|'tiff'|'heic'|'avif'|'webp'|null}
 */
export function sniffImageFormat(buf) {
  if (!buf || buf.length < 12) return null;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  const head4 = b.toString('latin1', 0, 4);
  if (head4 === 'II*\0' || head4 === 'MM\0*') return 'tiff';
  if (head4 === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('latin1', 4, 8) === 'ftyp') {
    const brand = b.toString('latin1', 8, 12);
    if (/^(avif|avis)$/.test(brand)) return 'avif';
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'heic';
  }
  return null;
}

// JPEG start-of-frame markers (SOF0-SOF15 minus DHT C4, JPG C8 and DAC CC): they carry the frame size.
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegDimensions(b) {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null; // not at a marker: malformed, give up
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte before a marker
      continue;
    }
    // Standalone markers have no length field (TEM, RSTn); SOI again is unexpected but harmless.
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / start of scan before any frame header
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (JPEG_SOF.has(marker)) {
      if (i + 9 > b.length || len < 7) return null;
      const height = b.readUInt16BE(i + 5);
      const width = b.readUInt16BE(i + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/**
 * Pixel size from the file header, without decoding: JPEG (first SOFn frame) and PNG (IHDR).
 * Anything else, or a short / malformed header, gives null (callers keep their old behaviour).
 * Never throws. Width x height is the stored size; EXIF rotation does not change the pixel count.
 * @returns {{width:number, height:number}|null}
 */
export function readImageDimensions(buf) {
  try {
    const format = sniffImageFormat(buf);
    if (!format) return null;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (format === 'jpeg') return jpegDimensions(b);
    if (format === 'png') {
      if (b.length < 24 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
      const width = b.readUInt32BE(16);
      const height = b.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Error for a photo that holds no usable pixels (0 bytes, truncated, corrupt). `code` is 'UNREADABLE_PHOTO'. */
function unreadablePhoto(meta, id, what, cause) {
  const name = meta?.filename ? String(meta.filename) : `attachment ${id}`;
  const err = new Error(`Unreadable photo: ${name} ${what}`);
  err.code = 'UNREADABLE_PHOTO';
  if (cause) err.cause = cause;
  return err;
}

const THUMBNAIL_ONLY_MIME =/^image\/(heic|heif|heic-sequence|heif-sequence|webp|avif)$/;
const THUMBNAIL_ONLY_EXT = /\.(heic|heif|webp|avif)$/i;

/** True when the attachment's declared type (MIME or extension) is one jimp cannot decode (HEIC / HEIF / WebP). */
export function isThumbnailOnlyFormat(meta) {
  if (!meta) return false;
  const mime = String(meta.mimeType ?? '').toLowerCase().split(';')[0].trim();
  return THUMBNAIL_ONLY_MIME.test(mime) || THUMBNAIL_ONLY_EXT.test(String(meta.filename ?? ''));
}

const SERVER_DECODABLE = new Set(['jpeg', 'png', 'gif', 'bmp', 'tiff']);
const MIME_OF = { jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff' };

const errMsg = (e) => (e && e.message ? e.message : String(e));

/**
 * Downloads an attachment as bytes the server can decode.
 *
 *  - HEIC / HEIF / WebP (declared MIME/extension or sniffed bytes) -> Jira thumbnail;
 *  - size > MAX_ORIGINAL_BYTES (from meta.size or Content-Length) -> Jira thumbnail;
 *  - JPEG/PNG header > MAX_ORIGINAL_PIXELS (checked before decoding) -> Jira thumbnail;
 *  - `decode` given and it throws on the original (e.g. a JPEG flavour jimp cannot read) -> thumbnail.
 *
 * EXIF is always taken from the ORIGINAL bytes (thumbnails have none): `exifBytes` is the original,
 * or its first 512 KB for oversized files, or null. If the thumbnail cannot be fetched the original
 * is used as before (so decode errors keep their specific "HEIC cannot be decoded" message).
 *
 * @param {string|number|{id?:string, attachmentId?:string, filename?:string, mimeType?:string, size?:number}} metaOrId
 * An empty original, or one that cannot be decoded with no usable thumbnail, throws an Error whose
 * `code` is 'UNREADABLE_PHOTO' and whose message starts with "Unreadable photo:".
 *
 * @param {{decode?:(buf:Buffer)=>Promise<any>, maxOriginalBytes?:number, maxOriginalPixels?:number, thumbnailEdge?:number}} [opts]
 *   `decode` (e.g. image.normalize) runs on the chosen bytes; its result is returned as `decoded`.
 * @returns {Promise<{buffer:Buffer, mimeType:string, source:'original'|'thumbnail', exifBytes:Buffer|null, decoded?:any, reason?:string}>}
 */
export async function downloadAttachmentDecodable(metaOrId, { decode, maxOriginalBytes = MAX_ORIGINAL_BYTES, maxOriginalPixels = MAX_ORIGINAL_PIXELS, thumbnailEdge = THUMBNAIL_EDGE } = {}) {
  const meta = metaOrId && typeof metaOrId === 'object' ? metaOrId : { id: metaOrId };
  const id = String(meta.attachmentId ?? meta.id ?? '');
  if (!id) throw new Error('attachment has no id');

  const thumbnail = async (reason, exifBytes, original) => {
    let thumb;
    try {
      thumb = await downloadAttachmentThumbnail(id, { width: thumbnailEdge, height: thumbnailEdge });
    } catch (err) {
      // No rendered preview: fall back to the original (old behaviour), downloading it if needed.
      const buffer = original ?? (await downloadAttachment(id));
      const out = { buffer, mimeType: meta.mimeType || 'application/octet-stream', source: 'original', exifBytes: exifBytes ?? buffer, reason: `${reason}; thumbnail unavailable: ${errMsg(err)}` };
      if (decode) {
        try {
          out.decoded = await decode(buffer);
        } catch (decodeErr) {
          // e.g. a HEIC/WebP photo Jira has no preview for: name the photo, so the reason is actionable.
          throw unreadablePhoto(meta, id, `could not be read, and Jira has no preview of it (${errMsg(decodeErr)})`, decodeErr);
        }
      }
      return out;
    }
    const out = { buffer: thumb.buffer, mimeType: thumb.mimeType, source: 'thumbnail', exifBytes: exifBytes ?? null, reason };
    if (decode) out.decoded = await decode(thumb.buffer);
    return out;
  };

  const headForExif = () => downloadAttachmentHead(id, EXIF_HEAD_BYTES).catch(() => null);

  const declaredSize = Number(meta.size);
  if (Number.isFinite(declaredSize) && declaredSize > maxOriginalBytes) {
    return thumbnail(`original is ${declaredSize} bytes`, await headForExif(), null);
  }

  let original;
  try {
    original = await downloadAttachment(id, { maxBytes: maxOriginalBytes });
  } catch (err) {
    if (err?.code === 'TOO_LARGE') {
      return thumbnail(`original is ${err.bytes} bytes`, await headForExif(), null);
    }
    if (/ is empty$/.test(errMsg(err))) throw unreadablePhoto(meta, id, 'is empty (0 bytes)', err);
    throw err;
  }

  const format = sniffImageFormat(original);
  if ((format && !SERVER_DECODABLE.has(format)) || (!format && isThumbnailOnlyFormat(meta))) {
    return thumbnail(`${format || 'declared ' + (meta.mimeType || meta.filename)} is not decodable on the server`, original, original);
  }
  // Pixel guard: the header says how big the decode would be. Unknown size -> decode as before.
  const dims = readImageDimensions(original);
  if (dims && dims.width * dims.height > maxOriginalPixels) {
    return thumbnail(`original is ${dims.width}x${dims.height} pixels`, original, original);
  }

  const mimeType = MIME_OF[format] || meta.mimeType || 'application/octet-stream';
  if (!decode) return { buffer: original, mimeType, source: 'original', exifBytes: original };
  try {
    const decoded = await decode(original);
    return { buffer: original, mimeType, source: 'original', exifBytes: original, decoded };
  } catch (decodeErr) {
    // 0 bytes and truncated / corrupt files end here: a clear 'unreadable photo' error, never a hang.
    const unreadable = () => unreadablePhoto(meta, id, `could not be read; it may be truncated or damaged (${errMsg(decodeErr)})`, decodeErr);
    let viaThumb;
    try {
      viaThumb = await downloadAttachmentThumbnail(id, { width: thumbnailEdge, height: thumbnailEdge });
    } catch {
      throw unreadable(); // keeps the original, more specific decode error in its message
    }
    let decoded;
    try {
      decoded = await decode(viaThumb.buffer);
    } catch {
      throw unreadable();
    }
    return {
      buffer: viaThumb.buffer,
      mimeType: viaThumb.mimeType,
      source: 'thumbnail',
      exifBytes: original,
      decoded,
      reason: `original could not be decoded: ${errMsg(decodeErr)}`,
    };
  }
}
