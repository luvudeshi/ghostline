/**
 * JPEG helpers for the upload path (pure, no DOM; unit-tested in test/ui-panel.jpeg.test.js).
 *
 * Why: Forge `invoke` requests are capped at 500 KB, so the browser re-encodes the after photo to a JPEG
 * whose base64 payload stays under MAX_BASE64_CHARS. Canvas re-encoding drops EXIF, which would make every
 * panel capture look metadata-less to the forensics layer. So we write a minimal, honest EXIF block back:
 * - live camera: DateTimeOriginal = the moment the technician pressed Snap;
 * - file picked: the ORIGINAL file's DateTimeOriginal is carried over (never refreshed), so an old
 *   photo still trips the "captured before the ticket" check. Its GPS position is not (#128, see
 *   uploadExifSegment in capture.js): the upload path never writes a location.
 */

/** Max base64 characters we send to `uploadAfterPhoto` (brief: payload < 350 KB). */
export const MAX_BASE64_CHARS = 350_000;
/** Longest edge of the uploaded photo. */
export const MAX_UPLOAD_EDGE = 1600;
export const QUALITY_STEPS = [0.92, 0.86, 0.8, 0.74, 0.68, 0.62, 0.56, 0.5, 0.44, 0.38];

export function base64Length(byteLength) {
  return 4 * Math.ceil(byteLength / 3);
}

/** Uint8Array -> base64 (chunked to avoid call-stack limits). */
export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Encode with stepped-down JPEG quality (then smaller scale) until the base64 payload fits.
 * @param {(quality:number, scale:number) => Promise<Uint8Array>} encode  draws + encodes at that scale
 * @param {{maxChars?:number, qualities?:number[], minScale?:number, extraBytes?:number}} [opts]
 *        extraBytes accounts for data appended afterwards (the EXIF block).
 * @returns {Promise<{bytes:Uint8Array, quality:number, scale:number, attempts:number}>}
 */
export async function encodeUnderLimit(encode, opts = {}) {
  const { maxChars = MAX_BASE64_CHARS, qualities = QUALITY_STEPS, minScale = 0.2, extraBytes = 0 } = opts;
  let scale = 1;
  let attempts = 0;
  while (scale >= minScale) {
    for (const q of qualities) {
      attempts += 1;
      const bytes = await encode(q, scale);
      if (base64Length(bytes.length + extraBytes) < maxChars) return { bytes, quality: q, scale, attempts };
    }
    scale *= 0.75;
  }
  throw new Error('Could not compress the photo under the upload limit');
}

// ---------------------------------------------------------------- EXIF writer (TIFF little-endian)

const TYPE = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5 };
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };

/** "YYYY:MM:DD HH:MM:SS" in UTC. */
export function exifDateString(date) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}:${p(d.getUTCMonth() + 1)}:${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(
    d.getUTCMinutes(),
  )}:${p(d.getUTCSeconds())}`;
}

function encodeValues(type, values) {
  if (type === TYPE.ASCII) {
    const s = `${values}\0`;
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i) & 0x7f;
    return out;
  }
  const size = TYPE_SIZE[type];
  const out = new Uint8Array(values.length * size);
  const dv = new DataView(out.buffer);
  values.forEach((v, i) => {
    if (type === TYPE.BYTE) dv.setUint8(i, v);
    else if (type === TYPE.SHORT) dv.setUint16(i * 2, v, true);
    else if (type === TYPE.LONG) dv.setUint32(i * 4, v, true);
    else if (type === TYPE.RATIONAL) {
      dv.setUint32(i * 8, v[0], true);
      dv.setUint32(i * 8 + 4, v[1], true);
    }
  });
  return out;
}

function countOf(type, values) {
  return type === TYPE.ASCII ? String(values).length + 1 : values.length;
}

/** Serialise one IFD placed at `offset` (relative to the TIFF header). */
function buildIfd(entries, offset) {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const headLen = 2 + 12 * sorted.length + 4;
  const encoded = sorted.map((e) => encodeValues(e.type, e.values));
  let dataLen = 0;
  for (const b of encoded) if (b.length > 4) dataLen += b.length + (b.length % 2);
  const out = new Uint8Array(headLen + dataLen);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, sorted.length, true);
  let dataPos = headLen;
  sorted.forEach((e, i) => {
    const base = 2 + i * 12;
    dv.setUint16(base, e.tag, true);
    dv.setUint16(base + 2, e.type, true);
    dv.setUint32(base + 4, countOf(e.type, e.values), true);
    const bytes = encoded[i];
    if (bytes.length <= 4) {
      out.set(bytes, base + 8);
    } else {
      dv.setUint32(base + 8, offset + dataPos, true);
      out.set(bytes, dataPos);
      dataPos += bytes.length + (bytes.length % 2);
    }
  });
  dv.setUint32(2 + 12 * sorted.length, 0, true); // no next IFD
  return out;
}

function toDms(deg) {
  const a = Math.abs(deg);
  const d = Math.floor(a);
  const mFloat = (a - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 10000);
  return [
    [d, 1],
    [m, 1],
    [s, 10000],
  ];
}

/**
 * Build a JPEG APP1 "Exif" segment (marker included).
 * @param {{capturedAt?: Date|string|null, gps?: {lat:number, lon:number}|null, software?: string, make?: string}} meta
 * @returns {Uint8Array}
 */
export function buildExifSegment({ capturedAt = null, gps = null, software = 'Ghostline panel capture', make = 'Ghostline' } = {}) {
  const hasDate = capturedAt != null && !Number.isNaN(new Date(capturedAt).getTime());
  const hasGps = gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lon);

  const exifEntries = [];
  if (hasDate) {
    const s = exifDateString(capturedAt);
    exifEntries.push({ tag: 0x9003, type: TYPE.ASCII, values: s }); // DateTimeOriginal
    exifEntries.push({ tag: 0x9004, type: TYPE.ASCII, values: s }); // CreateDate (DateTimeDigitized)
    exifEntries.push({ tag: 0x9011, type: TYPE.ASCII, values: '+00:00' }); // OffsetTimeOriginal
  }
  const gpsEntries = hasGps
    ? [
        { tag: 0x0000, type: TYPE.BYTE, values: [2, 3, 0, 0] },
        { tag: 0x0001, type: TYPE.ASCII, values: gps.lat >= 0 ? 'N' : 'S' },
        { tag: 0x0002, type: TYPE.RATIONAL, values: toDms(gps.lat) },
        { tag: 0x0003, type: TYPE.ASCII, values: gps.lon >= 0 ? 'E' : 'W' },
        { tag: 0x0004, type: TYPE.RATIONAL, values: toDms(gps.lon) },
      ]
    : [];

  const ifd0Entries = (exifPtr, gpsPtr) => {
    const e = [
      { tag: 0x010f, type: TYPE.ASCII, values: make },
      { tag: 0x0112, type: TYPE.SHORT, values: [1] }, // pixels are already upright
      { tag: 0x0131, type: TYPE.ASCII, values: software },
    ];
    if (exifEntries.length) e.push({ tag: 0x8769, type: TYPE.LONG, values: [exifPtr] });
    if (gpsEntries.length) e.push({ tag: 0x8825, type: TYPE.LONG, values: [gpsPtr] });
    return e;
  };

  // Pass 1: sizes (pointer values do not change sizes).
  const ifd0Size = buildIfd(ifd0Entries(0, 0), 8).length;
  const exifOffset = 8 + ifd0Size;
  const exifIfd = exifEntries.length ? buildIfd(exifEntries, exifOffset) : new Uint8Array(0);
  const gpsOffset = exifOffset + exifIfd.length;
  const gpsIfd = gpsEntries.length ? buildIfd(gpsEntries, gpsOffset) : new Uint8Array(0);
  const ifd0 = buildIfd(ifd0Entries(exifOffset, gpsOffset), 8);

  const tiffLen = 8 + ifd0.length + exifIfd.length + gpsIfd.length;
  const segLen = 2 + 6 + tiffLen; // length field counts itself
  const out = new Uint8Array(2 + segLen);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = 0xe1;
  dv.setUint16(2, segLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4); // "Exif\0\0"
  const t = 10;
  out.set([0x49, 0x49], t); // "II"
  dv.setUint16(t + 2, 42, true);
  dv.setUint32(t + 4, 8, true);
  out.set(ifd0, t + 8);
  out.set(exifIfd, t + 8 + ifd0.length);
  out.set(gpsIfd, t + 8 + ifd0.length + exifIfd.length);
  return out;
}

function isExifApp1(bytes, pos) {
  return (
    bytes[pos + 1] === 0xe1 &&
    bytes[pos + 4] === 0x45 &&
    bytes[pos + 5] === 0x78 &&
    bytes[pos + 6] === 0x69 &&
    bytes[pos + 7] === 0x66
  );
}

/**
 * Insert an APP1 Exif segment into a JPEG: after SOI (and after a JFIF APP0 if present), replacing any
 * existing Exif APP1. Returns the input unchanged if it is not a JPEG.
 * @param {Uint8Array} jpeg
 * @param {Uint8Array} app1
 */
export function insertExif(jpeg, app1) {
  if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8)) return jpeg;
  const keepHead = [];
  let pos = 2;
  const tail = [];
  // Walk leading APPn / COM segments.
  while (pos + 4 <= jpeg.length && jpeg[pos] === 0xff) {
    const marker = jpeg[pos + 1];
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (!isApp && marker !== 0xfe) break;
    const len = (jpeg[pos + 2] << 8) | jpeg[pos + 3];
    const seg = jpeg.subarray(pos, pos + 2 + len);
    if (isExifApp1(jpeg, pos)) {
      // drop the old Exif block
    } else if (marker === 0xe0 && !tail.length) {
      keepHead.push(seg);
    } else {
      tail.push(seg);
    }
    pos += 2 + len;
  }
  const rest = jpeg.subarray(pos);
  const parts = [jpeg.subarray(0, 2), ...keepHead, app1, ...tail, rest];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
