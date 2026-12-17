import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Jimp, JimpMime } from 'jimp';

// Only the network is mocked: real attachments.js, image.normalize (jimp) and photoSource.
const appRequest = vi.fn();
vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, default: { asApp: () => ({ requestJira: appRequest }), asUser: () => ({ requestJira: vi.fn() }) } };
});

const { downloadAttachmentDecodable, sniffImageFormat, isThumbnailOnlyFormat, MAX_ORIGINAL_BYTES } = await import('../src/pipeline/photoSource.js');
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
