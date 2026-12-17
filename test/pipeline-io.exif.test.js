import { describe, it, expect } from 'vitest';
import { Jimp, JimpMime } from 'jimp';
import { readExif, distanceMeters, parseExifDate } from '../src/pipeline/exif.js';
import { normalize } from '../src/pipeline/image.js';

// ---------------------------------------------------------------------------
// Minimal EXIF (TIFF, little-endian) writer so tests run on real metadata without fixtures.
// ---------------------------------------------------------------------------
const TYPE_SIZE = { 2: 1, 3: 2, 4: 4, 5: 8 };

function encodeValue(type, value) {
  if (type === 2) return Buffer.from(`${value}\0`, 'latin1');
  if (type === 3) {
    const b = Buffer.alloc(2 * value.length);
    value.forEach((v, i) => b.writeUInt16LE(v, i * 2));
    return b;
  }
  if (type === 4) {
    const b = Buffer.alloc(4 * value.length);
    value.forEach((v, i) => b.writeUInt32LE(v, i * 4));
    return b;
  }
  if (type === 5) {
    const b = Buffer.alloc(8 * value.length);
    value.forEach(([n, d], i) => {
      b.writeUInt32LE(n, i * 8);
      b.writeUInt32LE(d, i * 8 + 4);
    });
    return b;
  }
  throw new Error(`type ${type}`);
}

/** ifds: { ifd0: [[tag,type,value]], exif: [...], gps: [...] } -> APP1 payload */
function buildExif({ ifd0 = [], exif = [], gps = [] }) {
  const ifdSize = (n) => 2 + 12 * n + 4;
  const e0 = [...ifd0];
  if (exif.length) e0.push([0x8769, 4, [0]]);
  if (gps.length) e0.push([0x8825, 4, [0]]);
  const ifds = [['ifd0', e0], ...(exif.length ? [['exif', exif]] : []), ...(gps.length ? [['gps', gps]] : [])];
  let offset = 8;
  const ifdOffsets = {};
  for (const [name, entries] of ifds) {
    ifdOffsets[name] = offset;
    offset += ifdSize(entries.length);
  }
  if (ifdOffsets.exif) e0.find((e) => e[0] === 0x8769)[2] = [ifdOffsets.exif];
  if (ifdOffsets.gps) e0.find((e) => e[0] === 0x8825)[2] = [ifdOffsets.gps];
  const chunks = [];
  const tiffHeader = Buffer.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
  let dataOffset = offset;
  const data = [];
  const ifdBufs = ifds.map(([, entries]) => {
    const sorted = [...entries].sort((a, b) => a[0] - b[0]);
    const buf = Buffer.alloc(ifdSize(sorted.length));
    buf.writeUInt16LE(sorted.length, 0);
    sorted.forEach(([tag, type, value], i) => {
      const enc = encodeValue(type, value);
      const count = type === 2 ? enc.length : value.length;
      const at = 2 + i * 12;
      buf.writeUInt16LE(tag, at);
      buf.writeUInt16LE(type, at + 2);
      buf.writeUInt32LE(count, at + 4);
      if (enc.length <= 4) enc.copy(buf, at + 8);
      else {
        buf.writeUInt32LE(dataOffset, at + 8);
        data.push(enc);
        dataOffset += enc.length;
      }
    });
    return buf;
  });
  chunks.push(tiffHeader, ...ifdBufs, ...data);
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), ...chunks]);
}

function insertApp1(jpeg, payload) {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, payload, jpeg.subarray(2)]);
}

async function plainJpeg(w = 40, h = 20) {
  const img = new Jimp({ width: w, height: h, color: 0x3366ccff });
  // Left half red so orientation changes are observable.
  for (let x = 0; x < w / 2; x++) for (let y = 0; y < h; y++) img.setPixelColor(0xff0000ff, x, y);
  return img.getBuffer(JimpMime.jpeg, { quality: 95 });
}

const dms = (deg) => {
  const d = Math.floor(deg);
  const mFloat = (deg - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 1000);
  return [[d, 1], [m, 1], [s, 1000]];
};

describe('readExif', () => {
  it('returns all nulls for an image without EXIF', async () => {
    expect(await readExif(await plainJpeg())).toEqual({ capturedAt: null, capturedAtZoned: false, gps: null, make: null, model: null });
  });

  it('returns all nulls for garbage / empty input instead of throwing', async () => {
    const empty = { capturedAt: null, capturedAtZoned: false, gps: null, make: null, model: null };
    expect(await readExif(Buffer.from('definitely not an image'))).toEqual(empty);
    expect(await readExif(Buffer.alloc(0))).toEqual(empty);
    expect(await readExif(null)).toEqual(empty);
  });

  it('reads capture time (with offset), GPS, make and model', async () => {
    const payload = buildExif({
      ifd0: [
        [0x010f, 2, 'Apple'],
        [0x0110, 2, 'iPhone 17 Pro'],
      ],
      exif: [
        [0x9003, 2, '2026:12:01 09:30:00'],
        [0x9011, 2, '-05:00'],
      ],
      gps: [
        [0x0001, 2, 'N'],
        [0x0002, 5, dms(40.7128)],
        [0x0003, 2, 'W'],
        [0x0004, 5, dms(74.006)],
      ],
    });
    const meta = await readExif(insertApp1(await plainJpeg(), payload));
    expect(meta.make).toBe('Apple');
    expect(meta.model).toBe('iPhone 17 Pro');
    expect(meta.capturedAt).toBe('2026-12-01T14:30:00.000Z');
    expect(meta.capturedAtZoned).toBe(true);
    expect(meta.gps.lat).toBeCloseTo(40.7128, 4);
    expect(meta.gps.lon).toBeCloseTo(-74.006, 4);
  });

  it('treats zone-less EXIF time as UTC and ignores 0,0 GPS', async () => {
    const payload = buildExif({
      exif: [[0x9003, 2, '2026:06:15 23:59:58']],
      gps: [
        [0x0001, 2, 'N'],
        [0x0002, 5, [[0, 1], [0, 1], [0, 1]]],
        [0x0003, 2, 'E'],
        [0x0004, 5, [[0, 1], [0, 1], [0, 1]]],
      ],
    });
    const meta = await readExif(insertApp1(await plainJpeg(), payload));
    expect(meta.capturedAt).toBe('2026-06-15T23:59:58.000Z');
    expect(meta.capturedAtZoned).toBe(false);
    expect(meta.gps).toBeNull();
  });
});

describe('parseExifDate', () => {
  it('handles offsets, unset clocks and junk', () => {
    expect(parseExifDate('2026:01:02 03:04:05', '+02:00')).toBe('2026-01-02T01:04:05.000Z');
    expect(parseExifDate('0000:00:00 00:00:00')).toBeNull();
    expect(parseExifDate('yesterday')).toBeNull();
    expect(parseExifDate(undefined)).toBeNull();
  });
});

describe('distanceMeters', () => {
  it('is ~111 km per degree of latitude and 0 for the same point', () => {
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeGreaterThan(111000);
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeLessThan(111400);
    expect(distanceMeters({ lat: 51.5, lon: -0.12 }, { lat: 51.5, lon: -0.12 })).toBe(0);
  });
  it('measures short distances accurately (~69 m for 0.001 deg lon at 51.5N)', () => {
    expect(distanceMeters({ lat: 51.5, lon: 0 }, { lat: 51.5, lon: 0.001 })).toBeCloseTo(69.2, 0);
  });
  it('returns NaN when a point is missing', () => {
    expect(distanceMeters(null, { lat: 1, lon: 1 })).toBeNaN();
  });
});

describe('normalize + EXIF orientation', () => {
  it('rotates a portrait photo stored landscape with Orientation=6', async () => {
    const payload = buildExif({ ifd0: [[0x0112, 3, [6]]] });
    const jpeg = insertApp1(await plainJpeg(40, 20), payload);
    const out = await normalize(jpeg);
    expect(out.width).toBe(20);
    expect(out.height).toBe(40);
    // Orientation 6 = rotate 90 CW: the red left half ends up on top.
    const img = await Jimp.fromBuffer(out.buffer);
    const top = img.getPixelColor(10, 5);
    const r = (top >>> 24) & 0xff;
    const b = (top >>> 8) & 0xff;
    expect(r).toBeGreaterThan(200);
    expect(b).toBeLessThan(80);
  });
});
