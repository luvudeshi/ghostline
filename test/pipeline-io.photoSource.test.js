import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Jimp, JimpMime } from 'jimp';

// Only the network is mocked: real attachments.js, image.normalize (jimp) and photoSource.
const appRequest = vi.fn();
vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, default: { asApp: () => ({ requestJira: appRequest }), asUser: () => ({ requestJira: vi.fn() }) } };
});

const { downloadAttachmentDecodable, sniffImageFormat, isThumbnailOnlyFormat, readImageDimensions, MAX_ORIGINAL_BYTES, MAX_ORIGINAL_PIXELS } = await import(
  '../src/pipeline/photoSource.js'
);
const { normalize } = await import('../src/pipeline/image.js');

// iPhone-style HEIC container header: jimp cannot decode it (decode() throws "HEIC photos cannot be decoded").
const FAKE_HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'), Buffer.alloc(64, 7)]);
const FAKE_WEBP = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(64, 1)]);

let JPEG;
const jpeg = async (w, h) => new Jimp({ width: w, height: h, color: 0x3366ccff }).getBuffer(JimpMime.jpeg, { quality: 80 });

const headers = (h = {}) => ({ get: (k) => h[String(k).toLowerCase()] ?? null });
const ok = (buf, h = {}) => ({ ok: true, status: 200, headers: headers(h), arrayBuffer: async () => new Uint8Array(buf).buffer });
const notFound = () => ({ ok: false, status: 404, statusText: 'Not Found', text: async () => '', headers: headers() });

/** Routes requests by path so each test only declares what Jira would answer. */
function jira({ content, thumbnail, head } = {}) {
  appRequest.mockImplementation(async (route, init) => {
    const path = route.value;
    if (path.startsWith('/rest/api/3/attachment/thumbnail/')) return thumbnail ? thumbnail(path) : notFound();
    if (path.startsWith('/rest/api/3/attachment/content/')) {
      if (init?.headers?.Range) return head ? head(init.headers.Range) : notFound();
      return content ? content(path) : notFound();
    }
    throw new Error(`unexpected request ${path}`);
  });
}
const paths = () => appRequest.mock.calls.map(([r, init]) => (init?.headers?.Range ? `${r.value} [${init.headers.Range}]` : r.value));

beforeEach(async () => {
  appRequest.mockReset();
  JPEG ??= await jpeg(64, 48);
});

describe('sniffImageFormat / isThumbnailOnlyFormat', () => {
  it('recognises containers from magic bytes', () => {
    expect(sniffImageFormat(JPEG)).toBe('jpeg');
    expect(sniffImageFormat(FAKE_HEIC)).toBe('heic');
    expect(sniffImageFormat(FAKE_WEBP)).toBe('webp');
    expect(sniffImageFormat(Buffer.from('not an image at all'))).toBe(null);
  });
  it('flags HEIC / HEIF / WebP by MIME or extension', () => {
    expect(isThumbnailOnlyFormat({ mimeType: 'image/heic', filename: 'x' })).toBe(true);
    expect(isThumbnailOnlyFormat({ mimeType: 'application/octet-stream', filename: 'IMG_0001.HEIC' })).toBe(true);
    expect(isThumbnailOnlyFormat({ mimeType: 'image/webp', filename: 'a.webp' })).toBe(true);
    expect(isThumbnailOnlyFormat({ mimeType: 'image/jpeg', filename: 'a.jpg' })).toBe(false);
  });
});

describe('downloadAttachmentDecodable', () => {
  it('uses the original JPEG when it decodes (one request, EXIF bytes = original)', async () => {
    jira({ content: () => ok(JPEG) });
    const r = await downloadAttachmentDecodable({ id: '10', filename: 'a.jpg', mimeType: 'image/jpeg', size: JPEG.length }, { decode: (b) => normalize(b) });
    expect(r.source).toBe('original');
    expect(r.mimeType).toBe('image/jpeg');
    expect(r.exifBytes).toBe(r.buffer);
    expect(r.decoded).toMatchObject({ width: 64, height: 48 });
    expect(paths()).toEqual(['/rest/api/3/attachment/content/10?redirect=false']);
  });

  it('falls back to the Jira thumbnail for an iPhone HEIC (jimp would throw) and keeps the original for EXIF', async () => {
    const thumb = await jpeg(160, 120);
    jira({ content: () => ok(FAKE_HEIC), thumbnail: () => ok(thumb, { 'content-type': 'image/jpeg' }) });
    await expect(normalize(FAKE_HEIC)).rejects.toThrow(/HEIC/);
    const r = await downloadAttachmentDecodable({ id: '11', filename: 'IMG_0042.HEIC', mimeType: 'image/heic', size: FAKE_HEIC.length }, { decode: (b) => normalize(b) });
    expect(r.source).toBe('thumbnail');
    expect(r.mimeType).toBe('image/jpeg');
    expect(r.buffer).toEqual(thumb);
    expect(r.exifBytes).toEqual(FAKE_HEIC);
    expect(r.decoded).toMatchObject({ width: 160, height: 120 });
    expect(paths()).toEqual([
      '/rest/api/3/attachment/content/11?redirect=false',
      '/rest/api/3/attachment/thumbnail/11?redirect=false&fallbackToDefault=false&width=1600&height=1600',
    ]);
  });

  it('detects HEIC / WebP from the bytes even when Jira reports application/octet-stream or only an id is known', async () => {
    const thumb = await jpeg(32, 32);
    jira({ content: () => ok(FAKE_WEBP), thumbnail: () => ok(thumb) });
    const r = await downloadAttachmentDecodable('12');
    expect(r.source).toBe('thumbnail');
    expect(r.buffer).toEqual(thumb);
    expect(r.exifBytes).toEqual(FAKE_WEBP);
  });

  it('falls back to the thumbnail when the original claims to be JPEG but jimp cannot decode it', async () => {
    const corrupt = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 3)]);
    const thumb = await jpeg(40, 30);
    jira({ content: () => ok(corrupt), thumbnail: () => ok(thumb) });
    const r = await downloadAttachmentDecodable({ id: '13', filename: 'odd.jpg', mimeType: 'image/jpeg' }, { decode: (b) => normalize(b) });
    expect(r.source).toBe('thumbnail');
    expect(r.reason).toMatch(/could not be decoded/);
    expect(r.exifBytes).toEqual(corrupt);
  });

  it('keeps the specific HEIC error when Jira has no rendered thumbnail', async () => {
    jira({ content: () => ok(FAKE_HEIC), thumbnail: () => notFound() });
    await expect(
      downloadAttachmentDecodable({ id: '14', filename: 'IMG.HEIC', mimeType: 'image/heic' }, { decode: (b) => normalize(b) }),
    ).rejects.toThrow(/HEIC photos cannot be decoded/);
  });

  it("a HEIC or WebP photo with no Jira preview is an 'Unreadable photo' error that names the photo", async () => {
    for (const [id, filename, mimeType, bytes, detail] of [
      ['16', 'IMG_0002.HEIC', 'image/heic', FAKE_HEIC, /HEIC photos cannot be decoded/],
      ['17', 'PXL_0001.webp', 'image/webp', FAKE_WEBP, /WebP photos cannot be decoded/],
    ]) {
      jira({ content: () => ok(bytes), thumbnail: () => notFound() });
      const err = await downloadAttachmentDecodable({ id, filename, mimeType }, { decode: (b) => normalize(b) }).catch((e) => e);
      expect(err.code).toBe('UNREADABLE_PHOTO');
      expect(err.message.startsWith(`Unreadable photo: ${filename} could not be read, and Jira has no preview of it (`)).toBe(true);
      expect(err.message).toMatch(detail);
    }
  });

  it('never downloads a >15 MB original whole: thumbnail for pixels, a Range read for EXIF', async () => {
    const thumb = await jpeg(100, 75);
    const head = Buffer.concat([JPEG.subarray(0, 20), Buffer.alloc(100)]);
    jira({ thumbnail: () => ok(thumb), head: () => ({ ...ok(head), status: 206 }) });
    const r = await downloadAttachmentDecodable(
      { id: '15', filename: '48mp.jpg', mimeType: 'image/jpeg', size: MAX_ORIGINAL_BYTES + 1 },
      { decode: (b) => normalize(b) },
    );
    expect(r.source).toBe('thumbnail');
    expect(r.exifBytes).toEqual(head);
    expect(r.decoded).toMatchObject({ width: 100, height: 75 });
    expect(paths()).toEqual([
      '/rest/api/3/attachment/content/15?redirect=false [bytes=0-524287]',
      '/rest/api/3/attachment/thumbnail/15?redirect=false&fallbackToDefault=false&width=1600&height=1600',
    ]);
  });

  it('switches to the thumbnail when Content-Length reveals an oversized original (size unknown up front)', async () => {
    const thumb = await jpeg(50, 50);
    let bodyRead = false;
    jira({
      content: () => ({ ...ok(JPEG, { 'content-length': String(MAX_ORIGINAL_BYTES + 10) }), arrayBuffer: async () => ((bodyRead = true), new ArrayBuffer(0)) }),
      head: () => ok(JPEG.subarray(0, 50)),
      thumbnail: () => ok(thumb),
    });
    const r = await downloadAttachmentDecodable('16');
    expect(r.source).toBe('thumbnail');
    expect(bodyRead).toBe(false);
    expect(r.exifBytes?.length).toBe(50);
  });

  it('EXIF capture time survives the thumbnail fallback in loadPhoto (read from the HEIC original)', async () => {
    vi.resetModules();
    vi.doMock('../src/pipeline/exif.js', () => ({
      readExif: vi.fn(async (buf) =>
        buf && Buffer.from(buf).equals(FAKE_HEIC)
          ? { capturedAt: '2026-12-01T09:58:00.000Z', capturedAtZoned: true, gps: { lat: 1, lon: 2 }, make: 'Apple', model: 'iPhone' }
          : { capturedAt: null, capturedAtZoned: false, gps: null, make: null, model: null },
      ),
      distanceMeters: () => NaN,
    }));
    const { loadPhoto } = await import('../src/pipeline/analyze.js');
    const thumb = await jpeg(160, 120);
    jira({ content: () => ok(FAKE_HEIC), thumbnail: () => ok(thumb) });
    const { ref, image } = await loadPhoto({ id: '17', filename: 'IMG_0042.HEIC', mimeType: 'image/heic', created: '2026-12-01T10:00:00Z' });
    expect(ref.capturedAt).toBe('2026-12-01T09:58:00.000Z');
    expect(ref.gps).toEqual({ lat: 1, lon: 2 });
    expect(ref.analysedSize).toEqual({ width: 160, height: 120 });
    expect(image.width).toBe(160);
    expect(ref.dhash).toMatch(/^[0-9a-f]+$/);
    vi.doUnmock('../src/pipeline/exif.js');
  });
});

// ---------------------------------------------------------------------------------------------
// Pixel guard (#82): header dimensions are read before any decode.
// ---------------------------------------------------------------------------------------------

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const seg = (marker, payload) => Buffer.from([0xff, marker, ...u16(payload.length + 2), ...payload]);
/** Tiny synthetic JPEG header: SOI, optional extra segments, a SOFn frame header, then junk "scan" bytes. */
const jpegHeader = (w, h, { sof = 0xc0, before = [] } = {}) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), ...before, seg(sof, [8, ...u16(h), ...u16(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), Buffer.alloc(32, 0x55)]);
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
/** Tiny synthetic PNG header: signature + IHDR. */
const pngHeader = (w, h) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...Buffer.from('IHDR'), ...u32(w), ...u32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
const APP1 = seg(0xe1, [...Buffer.from('Exif\0\0'), ...Buffer.alloc(300, 1)]);

describe('readImageDimensions', () => {
  it('reads JPEG SOF0 / SOF2 frame headers, also behind APPn segments and fill bytes', () => {
    expect(readImageDimensions(jpegHeader(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(readImageDimensions(jpegHeader(8000, 6000, { sof: 0xc2 }))).toEqual({ width: 8000, height: 6000 });
    expect(readImageDimensions(jpegHeader(16000, 3000, { before: [APP1, seg(0xdb, Array(65).fill(1)), Buffer.from([0xff]), seg(0xc4, Array(20).fill(0))] }))).toEqual({
      width: 16000,
      height: 3000,
    });
    expect(readImageDimensions(JPEG)).toEqual({ width: 64, height: 48 }); // a real jimp-encoded JPEG
  });

  it('reads the PNG IHDR', () => {
    expect(readImageDimensions(pngHeader(1290, 2796))).toEqual({ width: 1290, height: 2796 });
  });

  it('returns null (never throws) for unknown, garbage, short or malformed headers', () => {
    const cases = [
      null,
      undefined,
      Buffer.alloc(0),
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from('not an image at all'),
      FAKE_HEIC,
      FAKE_WEBP,
      Buffer.from('GIF89a\x10\x00\x10\x00', 'latin1'),
      jpegHeader(4000, 3000).subarray(0, 8), // cut inside the frame size
      Buffer.concat([Buffer.from([0xff, 0xd8]), APP1.subarray(0, 40)]), // APP1 longer than the file
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]), Buffer.alloc(20)]), // segment length < 2
      Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(40, 0x12)]), // no marker after SOI
      Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xda, [1, 2, 3]), Buffer.alloc(20)]), // scan before any frame
      jpegHeader(0, 3000), // zero width
      pngHeader(1290, 2796).subarray(0, 20),
      Buffer.concat([pngHeader(10, 10).subarray(0, 12), Buffer.from('JUNK'), Buffer.alloc(16)]),
    ];
    for (const c of cases) expect(readImageDimensions(c)).toBe(null);
    for (let n = 0; n < 300; n++) {
      const junk = Buffer.from(Array.from({ length: 2 + ((n * 37) % 90) }, (_, i) => (n * 131 + i * 97) & 0xff));
      junk[0] = 0xff;
      junk[1] = 0xd8;
      junk[2] = 0xff;
      expect(() => readImageDimensions(junk)).not.toThrow();
    }
  });
});

describe('downloadAttachmentDecodable: pixel guard', () => {
  it(`uses the thumbnail for a JPEG over ${MAX_ORIGINAL_PIXELS} pixels that is under the byte limit (EXIF from the original)`, async () => {
    const big = jpegHeader(8000, 6000, { before: [APP1] }); // "48 MP", a few hundred bytes
    const thumb = await jpeg(160, 120);
    const decode = vi.fn((b) => normalize(b));
    jira({ content: () => ok(big), thumbnail: () => ok(thumb, { 'content-type': 'image/jpeg' }) });
    const r = await downloadAttachmentDecodable({ id: '20', filename: '48mp.jpg', mimeType: 'image/jpeg', size: big.length }, { decode });
    expect(r.source).toBe('thumbnail');
    expect(r.reason).toMatch(/8000x6000 pixels/);
    expect(r.exifBytes).toEqual(big);
    expect(r.decoded).toMatchObject({ width: 160, height: 120 });
    expect(decode).toHaveBeenCalledTimes(1); // the original is never decoded
    expect(decode.mock.calls[0][0]).toEqual(thumb);
    expect(paths()).toEqual([
      '/rest/api/3/attachment/content/20?redirect=false',
      '/rest/api/3/attachment/thumbnail/20?redirect=false&fallbackToDefault=false&width=1600&height=1600',
    ]);
  });

  it('uses the thumbnail for a 16000x3000 PNG panorama, also with no decode (evidence card path)', async () => {
    const pano = pngHeader(16000, 3000);
    const thumb = await jpeg(160, 30);
    jira({ content: () => ok(pano), thumbnail: () => ok(thumb, { 'content-type': 'image/jpeg' }) });
    const r = await downloadAttachmentDecodable('21');
    expect(r.source).toBe('thumbnail');
    expect(r.buffer).toEqual(thumb);
    expect(r.exifBytes).toEqual(pano);
  });

  it('keeps the original for photos at or under the limit (12 MP phone photo, 1290x2796 screenshot)', async () => {
    jira({ content: () => ok(JPEG) });
    const r = await downloadAttachmentDecodable({ id: '22', filename: 'a.jpg' }, { decode: (b) => normalize(b), maxOriginalPixels: 64 * 48 });
    expect(r.source).toBe('original');
    expect(paths()).toEqual(['/rest/api/3/attachment/content/22?redirect=false']);
    expect(MAX_ORIGINAL_PIXELS).toBeGreaterThanOrEqual(4000 * 3000);
    expect(1290 * 2796).toBeLessThan(MAX_ORIGINAL_PIXELS);
  });

  it('decodes the original as before when the oversized photo has no Jira thumbnail', async () => {
    jira({ content: () => ok(JPEG), thumbnail: () => notFound() });
    const r = await downloadAttachmentDecodable({ id: '23', filename: 'a.jpg', mimeType: 'image/jpeg' }, { decode: (b) => normalize(b), maxOriginalPixels: 1000 });
    expect(r.source).toBe('original');
    expect(r.reason).toMatch(/64x48 pixels; thumbnail unavailable/);
    expect(r.decoded).toMatchObject({ width: 64, height: 48 });
  });
});

describe('downloadAttachmentDecodable: unreadable photos', () => {
  it("a 0-byte file is an 'Unreadable photo' error, with no thumbnail request", async () => {
    jira({ content: () => ok(Buffer.alloc(0)), thumbnail: () => ok(JPEG) });
    const err = await downloadAttachmentDecodable({ id: '30', filename: 'empty.jpg', mimeType: 'image/jpeg' }, { decode: (b) => normalize(b) }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('UNREADABLE_PHOTO');
    expect(err.message).toBe('Unreadable photo: empty.jpg is empty (0 bytes)');
    expect(paths()).toEqual(['/rest/api/3/attachment/content/30?redirect=false']);
  });

  it("a truncated JPEG with no thumbnail is an 'Unreadable photo' error that keeps the decode detail", async () => {
    const real = await jpeg(200, 150);
    const truncated = real.subarray(0, Math.floor(real.length / 2));
    jira({ content: () => ok(truncated), thumbnail: () => notFound() });
    const err = await downloadAttachmentDecodable({ id: '31', filename: 'cut.jpg', mimeType: 'image/jpeg' }, { decode: (b) => normalize(b) }).catch((e) => e);
    expect(err.code).toBe('UNREADABLE_PHOTO');
    expect(err.message).toMatch(/^Unreadable photo: cut\.jpg could not be read; it may be truncated or damaged \(Unsupported or corrupt image: /);
  });

  it('a truncated JPEG that Jira can still render uses the thumbnail (as before)', async () => {
    const real = await jpeg(200, 150);
    const thumb = await jpeg(100, 75);
    jira({ content: () => ok(real.subarray(0, 300)), thumbnail: () => ok(thumb) });
    const r = await downloadAttachmentDecodable({ id: '32', filename: 'cut.jpg' }, { decode: (b) => normalize(b) });
    expect(r.source).toBe('thumbnail');
    expect(r.decoded).toMatchObject({ width: 100, height: 75 });
  });

  it('normalize runs one decode at a time and a failed decode does not block the next', async () => {
    const results = await Promise.allSettled([normalize(JPEG), normalize(Buffer.from('broken bytes here')), normalize(await jpeg(32, 16))]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(results[2].value).toMatchObject({ width: 32, height: 16 });
  });
});
