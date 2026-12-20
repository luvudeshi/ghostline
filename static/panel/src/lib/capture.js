/**
 * Browser-side capture helpers (canvas/DOM). The maths lives in vision.js / jpeg.js / geometry.js.
 */
import { ALIGN_H, ALIGN_W, alignment, edgeOverlay, sobel, toGray } from './vision.js';
import { coverCrop, fitWithin } from './geometry.js';
import { chooseUploadSize } from './mobileCapture.js';
import * as exifr from 'exifr/dist/lite.esm.mjs';
import {
  MAX_UPLOAD_EDGE,
  buildExifSegment,
  bytesToBase64,
  encodeUnderLimit,
  insertExif,
} from './jpeg.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true });
}

/** Natural size of an <img>, <video>, canvas or ImageBitmap. */
export function sourceSize(src) {
  if (!src) return { width: 0, height: 0 };
  if ('videoWidth' in src) return { width: src.videoWidth, height: src.videoHeight };
  if ('naturalWidth' in src) return { width: src.naturalWidth, height: src.naturalHeight };
  return { width: src.width, height: src.height };
}

/** Load a data/object URL into a decoded HTMLImageElement. */
export function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This file could not be read as an image.'));
    img.src = url;
  });
}

/** A usable source rectangle inside a width x height source, or null. */
function validRect(rect, width, height) {
  if (!rect) return null;
  const { sx, sy, sw, sh } = rect;
  if (![sx, sy, sw, sh].every(Number.isFinite) || sw < 1 || sh < 1) return null;
  if (sx < 0 || sy < 0 || sx + sw > width + 1 || sy + sh > height + 1) return null;
  return { sx, sy, sw: Math.min(sw, width - sx), sh: Math.min(sh, height - sy) };
}

/**
 * Grayscale ALIGN_W x ALIGN_H template of `src`, cropped like `object-fit: cover` to `aspect`
 * (the BEFORE photo's aspect), so the template matches what is shown in the capture stage.
 * `rect` (source pixels) overrides the crop: the live camera passes the letterboxed ghost frame.
 */
export function grayTemplate(src, aspect, canvas = makeCanvas(ALIGN_W, ALIGN_H), rect = null) {
  const { width, height } = sourceSize(src);
  if (!width || !height) return null;
  const { sx, sy, sw, sh } = validRect(rect, width, height) || coverCrop(width, height, aspect || width / height);
  const c = ctx2d(canvas || makeCanvas(ALIGN_W, ALIGN_H));
  c.drawImage(src, sx, sy, sw, sh, 0, 0, ALIGN_W, ALIGN_H);
  return toGray(c.getImageData(0, 0, ALIGN_W, ALIGN_H).data, ALIGN_W, ALIGN_H);
}

/** Alignment of `src` (optionally only its `rect`) against the BEFORE template. */
export function scoreSource(src, beforeGray, aspect, canvas, rect = null) {
  const g = grayTemplate(src, aspect, canvas, rect);
  if (!g || !beforeGray) return null;
  return alignment(beforeGray, g, ALIGN_W, ALIGN_H);
}

/** Edge-only ghost of the BEFORE photo as a transparent PNG data URL. */
export function edgeGhostDataUrl(img, maxEdge = 640) {
  const { width, height } = sourceSize(img);
  const { width: w, height: h } = fitWithin(width, height, maxEdge);
  const canvas = makeCanvas(w, h);
  const c = ctx2d(canvas);
  c.drawImage(img, 0, 0, w, h);
  const gray = toGray(c.getImageData(0, 0, w, h).data, w, h);
  const rgba = edgeOverlay(sobel(gray, w, h), w, h);
  const out = new ImageData(rgba, w, h);
  c.clearRect(0, 0, w, h);
  c.putImageData(out, 0, 0);
  return canvas.toDataURL('image/png');
}

/**
 * Freeze the current video frame, cropped to exactly what the ghost frame showed (`rect` in video pixels,
 * else the cover crop to `aspect`) and capped at MAX_UPLOAD_EDGE.
 * @returns {HTMLCanvasElement}
 */
export function snapVideo(video, aspect, rect = null) {
  const { width, height } = sourceSize(video);
  if (!width || !height) throw new Error('The camera has not produced a frame yet.');
  const { sx, sy, sw, sh } = validRect(rect, width, height) || coverCrop(width, height, aspect);
  const { width: w, height: h } = fitWithin(sw, sh, MAX_UPLOAD_EDGE);
  const canvas = makeCanvas(w, h);
  canvas.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  return canvas;
}

/** Draw a whole image (file path keeps the technician's full framing), capped at MAX_UPLOAD_EDGE. */
export function imageToCanvas(img) {
  const { width, height } = sourceSize(img);
  const { width: w, height: h } = fitWithin(width, height, MAX_UPLOAD_EDGE);
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext('2d');
  // JPEG has no alpha: without this, transparent PNG areas encode as black. White matches the
  // server's flattenOnWhite for before photos.
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(img, 0, 0, w, h);
  return canvas;
}

function canvasToBytes(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('The browser couldn’t encode the photo.'));
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * One id per captured photo, sent with every attempt to upload it (the first send and each "Try again"),
 * so the resolver attaches and verifies it at most once even when a reply is lost on a flaky link.
 */
export function newUploadId(cryptoImpl = typeof crypto !== 'undefined' ? crypto : null) {
  if (typeof cryptoImpl?.randomUUID === 'function') return cryptoImpl.randomUUID();
  const b = new Uint8Array(16);
  if (typeof cryptoImpl?.getRandomValues === 'function') cryptoImpl.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // RFC 4122 version 4
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function canvasPreviewUrl(canvas) {
  return canvas.toDataURL('image/jpeg', 0.85);
}

/**
 * The EXIF block the uploaded after photo carries: the capture time only. Location is never written
 * (#128): the photo is uploaded as the app and anyone who can see the work item can download it, so a
 * picked file's GPS position is stripped here, like a camera snap (which never had one).
 * @param {{capturedAt?: Date|string|null}} meta  any `gps` in it is ignored
 */
export function uploadExifSegment(meta) {
  return buildExifSegment({ capturedAt: meta?.capturedAt ?? null, gps: null });
}

/**
 * Compress the frozen photo to a JPEG under the upload budget and stamp honest EXIF (capture time, no GPS).
 * @param {HTMLCanvasElement} canvas
 * @param {{capturedAt: Date|string|null}} meta
 * @returns {Promise<{base64:string, mimeType:'image/jpeg', bytes:number, quality:number, width:number, height:number}>}
 */
export async function encodeForUpload(canvas, meta, connection = typeof navigator !== 'undefined' ? navigator.connection : null) {
  const exif = uploadExifSegment(meta);
  // Slow links (2G, Data Saver) start smaller; the quality/scale search below still guarantees the budget.
  const start = chooseUploadSize({ width: canvas.width, height: canvas.height }, connection);
  if (start.scale < 1) {
    const resized = makeCanvas(start.width, start.height);
    resized.getContext('2d').drawImage(canvas, 0, 0, resized.width, resized.height);
    canvas = resized; // eslint-disable-line no-param-reassign
  }
  let last = { width: canvas.width, height: canvas.height };
  const { bytes, quality } = await encodeUnderLimit(
    async (q, scale) => {
      if (scale === 1) {
        last = { width: canvas.width, height: canvas.height };
        return canvasToBytes(canvas, q);
      }
      const small = makeCanvas(canvas.width * scale, canvas.height * scale);
      small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
      last = { width: small.width, height: small.height };
      return canvasToBytes(small, q);
    },
    { extraBytes: exif.length },
  );
  const withExif = insertExif(bytes, exif);
  return {
    base64: bytesToBase64(withExif),
    mimeType: 'image/jpeg',
    bytes: withExif.length,
    quality,
    ...last,
  };
}

const EXIF_DATE = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;
const EXIF_OFFSET = /^([+-])(\d{2}):?(\d{2})$/;

/**
 * A picked file's capture time as an ISO instant, from raw EXIF strings (same rules as the server's
 * src/pipeline/exif.js parseExifDate): the file's own OffsetTimeOriginal when it has one, otherwise the
 * camera's wall clock read in this browser's time zone. Unset clocks ("0000:00:00 00:00:00", which a
 * reviving parser turns into 1899) and dates outside 1990..2100 are no capture time, never a date that
 * would flag the photo as taken before the work item was reported.
 * @param {{DateTimeOriginal?:string, CreateDate?:string, OffsetTimeOriginal?:string, OffsetTime?:string}|null} tags
 * @returns {string|null}
 */
export function fileCaptureTime(tags) {
  const raw = tags?.DateTimeOriginal || tags?.CreateDate;
  const m = typeof raw === 'string' ? EXIF_DATE.exec(raw.trim()) : null;
  if (!m || m[1] === '0000') return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const offsetRaw = tags?.OffsetTimeOriginal ?? tags?.OffsetTime;
  const o = typeof offsetRaw === 'string' ? EXIF_OFFSET.exec(offsetRaw.trim()) : null;
  const ms = o
    ? Date.UTC(y, mo - 1, d, h, mi, s) - (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) * 60000
    : new Date(y, mo - 1, d, h, mi, s).getTime();
  const date = new Date(ms);
  if (!Number.isFinite(ms) || date.getUTCFullYear() < 1990 || date.getUTCFullYear() > 2100) return null;
  return date.toISOString();
}

/**
 * Read the capture time from a picked file's own EXIF (never invented). Missing data stays null.
 * The file's GPS position is ignored: the uploaded copy never carries one (uploadExifSegment), so
 * `gps` is always null.
 * The lite exifr build rejects a tag list (`parse(file, ['DateTimeOriginal'])` throws "undefined is
 * not iterable"), which silently dropped every picked file's capture time: parse with options and
 * keep the raw date strings (fileCaptureTime).
 * @param {File|Blob|ArrayBuffer|Uint8Array} file
 */
export async function readFileMeta(file) {
  try {
    const tags = await exifr.parse(file, { gps: false, reviveValues: false }).catch(() => null);
    return { capturedAt: fileCaptureTime(tags), gps: null };
  } catch {
    return { capturedAt: null, gps: null };
  }
}

/** Human-readable reason for a getUserMedia failure. */
export function cameraErrorMessage(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access is blocked for this page. Allow camera access for this site, or take the photo with your phone’s camera.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The camera is being used by another app.';
  if (name === 'Unsupported' || name === 'NotSupportedError' || name === 'TypeError') {
    return 'This browser doesn’t allow the live camera here. Take the photo with your phone’s camera, or upload one.';
  }
  return 'The camera couldn’t be started. Take the photo with your phone’s camera, or upload one.';
}

export function cameraSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}
