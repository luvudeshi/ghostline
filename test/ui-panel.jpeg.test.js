import { describe, it, expect } from 'vitest';
import exifr from 'exifr';
import { Jimp } from 'jimp';
import {
  base64Length,
  bytesToBase64,
  encodeUnderLimit,
  exifDateString,
  buildExifSegment,
  insertExif,
} from '../static/panel/src/lib/jpeg.js';

async function tinyJpeg() {
  const img = new Jimp({ width: 32, height: 24, color: 0x336699ff });
  return new Uint8Array(await img.getBuffer('image/jpeg'));
}

describe('ui-panel jpeg: size budget', () => {
  it('base64Length matches btoa output', () => {
    for (const n of [0, 1, 2, 3, 4, 100, 1001]) {
      const bytes = new Uint8Array(n).fill(65);
      expect(bytesToBase64(bytes).length).toBe(base64Length(n));
    }
  });

  it('bytesToBase64 round-trips large buffers', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 251);
    const back = Buffer.from(bytesToBase64(bytes), 'base64');
    expect(back.equals(Buffer.from(bytes))).toBe(true);
  });

  it('steps quality down until the payload fits', async () => {
    const calls = [];
    const encode = async (q, scale) => {
      calls.push([q, scale]);
      return new Uint8Array(Math.round(400_000 * q * scale));
    };
    const r = await encodeUnderLimit(encode, { maxChars: 350_000 });
    expect(base64Length(r.bytes.length)).toBeLessThan(350_000);
    expect(r.scale).toBe(1);
    expect(r.quality).toBeLessThan(0.92);
    expect(calls[0]).toEqual([0.92, 1]);
  });

  it('falls back to a smaller scale when quality alone is not enough', async () => {
    const encode = async (q, scale) => new Uint8Array(Math.round(2_000_000 * scale * scale * (0.5 + q / 2)));
    const r = await encodeUnderLimit(encode, { maxChars: 350_000 });
    expect(r.scale).toBeLessThan(1);
    expect(base64Length(r.bytes.length)).toBeLessThan(350_000);
  });

  it('reserves room for extra bytes and gives up eventually', async () => {
    await expect(encodeUnderLimit(async () => new Uint8Array(10), { maxChars: 10 })).rejects.toThrow(/upload limit/);
  });
});

describe('ui-panel jpeg: EXIF writer', () => {
  it('formats EXIF dates in UTC', () => {
    expect(exifDateString(new Date('2026-12-17T09:05:03Z'))).toBe('2026:12:17 09:05:03');
  });

  it('writes DateTimeOriginal + GPS that exifr (backend parser) reads back', async () => {
    const jpeg = await tinyJpeg();
    const seg = buildExifSegment({ capturedAt: '2026-12-17T10:20:30Z', gps: { lat: 51.5007, lon: -0.1246 } });
    const out = insertExif(jpeg, seg);
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    const tags = await exifr.parse(Buffer.from(out), { tiff: true, exif: true, gps: true });
    expect(tags.Make).toBe('Ghostline');
    expect(tags.Orientation === 1 || tags.Orientation === 'Horizontal (normal)').toBe(true);
    expect(tags.DateTimeOriginal).toBeInstanceOf(Date);
    // exifr treats EXIF dates as local time of the parser; Forge runs in UTC.
    const d = tags.DateTimeOriginal;
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([
      2026, 11, 17, 10, 20, 30,
    ]);
    expect(tags.latitude).toBeCloseTo(51.5007, 4);
    expect(tags.longitude).toBeCloseTo(-0.1246, 4);
    // still a decodable JPEG
    const img = await Jimp.read(Buffer.from(out));
    expect(img.bitmap.width).toBe(32);
  });

  it('omits date/GPS when unknown (never invents metadata)', async () => {
    const out = insertExif(await tinyJpeg(), buildExifSegment({ capturedAt: null, gps: null }));
    const tags = await exifr.parse(Buffer.from(out), { tiff: true, exif: true, gps: true });
    expect(tags.Software).toBe('Ghostline panel capture');
    expect(tags.DateTimeOriginal).toBeUndefined();
    expect(tags.latitude).toBeUndefined();
  });

  it('replaces an existing Exif block instead of duplicating it', async () => {
    const once = insertExif(await tinyJpeg(), buildExifSegment({ capturedAt: '2020-01-01T00:00:00Z' }));
    const twice = insertExif(once, buildExifSegment({ capturedAt: '2026-06-01T12:00:00Z' }));
    let count = 0;
    for (let i = 0; i < twice.length - 7; i += 1) {
      if (twice[i] === 0xff && twice[i + 1] === 0xe1 && twice[i + 4] === 0x45 && twice[i + 5] === 0x78) count += 1;
    }
    expect(count).toBe(1);
    const tags = await exifr.parse(Buffer.from(twice), { exif: true });
    expect(tags.DateTimeOriginal.getFullYear()).toBe(2026);
  });

  it('leaves non-JPEG input untouched', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    expect(insertExif(png, buildExifSegment({}))).toBe(png);
  });
});
