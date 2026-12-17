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

const THUMBNAIL_ONLY_MIME = /^image\/(heic|heif|heic-sequence|heif-sequence|webp|avif)$/;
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
 *  - `decode` given and it throws on the original (e.g. a JPEG flavour jimp cannot read) -> thumbnail.
 *
 * EXIF is always taken from the ORIGINAL bytes (thumbnails have none): `exifBytes` is the original,
 * or its first 512 KB for oversized files, or null. If the thumbnail cannot be fetched the original
 * is used as before (so decode errors keep their specific "HEIC cannot be decoded" message).
 *
 * @param {string|number|{id?:string, attachmentId?:string, filename?:string, mimeType?:string, size?:number}} metaOrId
 * @param {{decode?:(buf:Buffer)=>Promise<any>, maxOriginalBytes?:number, thumbnailEdge?:number}} [opts]
 *   `decode` (e.g. image.normalize) runs on the chosen bytes; its result is returned as `decoded`.
 * @returns {Promise<{buffer:Buffer, mimeType:string, source:'original'|'thumbnail', exifBytes:Buffer|null, decoded?:any, reason?:string}>}
 */
export async function downloadAttachmentDecodable(metaOrId, { decode, maxOriginalBytes = MAX_ORIGINAL_BYTES, thumbnailEdge = THUMBNAIL_EDGE } = {}) {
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
      if (decode) out.decoded = await decode(buffer);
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
    throw err;
  }

  const format = sniffImageFormat(original);
  if ((format && !SERVER_DECODABLE.has(format)) || (!format && isThumbnailOnlyFormat(meta))) {
    return thumbnail(`${format || 'declared ' + (meta.mimeType || meta.filename)} is not decodable on the server`, original, original);
  }

  const mimeType = MIME_OF[format] || meta.mimeType || 'application/octet-stream';
  if (!decode) return { buffer: original, mimeType, source: 'original', exifBytes: original };
  try {
    const decoded = await decode(original);
    return { buffer: original, mimeType, source: 'original', exifBytes: original, decoded };
  } catch (decodeErr) {
    let viaThumb;
    try {
      viaThumb = await downloadAttachmentThumbnail(id, { width: thumbnailEdge, height: thumbnailEdge });
    } catch {
      throw decodeErr; // keep the original, more specific decode error
    }
    const decoded = await decode(viaThumb.buffer);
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
