// Panel: "Use the sample after photo" sends a photo dated now. The bundled after photos carry EXIF with an
// unset clock, so sent as they are the photo checks flag every sample verdict with "No capture time".
import { describe, it, expect, vi, afterEach } from 'vitest';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSampleAfter } from '../static/panel/src/lib/sampleAfter.js';
import { readExif } from '../src/pipeline/exif.js';
import { dhash } from '../src/pipeline/hash.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundled = (caseId) => readFileSync(path.join(root, 'static', 'audit', 'public', 'sample', caseId, 'after.jpg'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('sample after photo capture time', () => {
  it('stamps the capture time at send, keeping the pixels', async () => {
    const at = Date.UTC(2027, 0, 5, 9, 30, 15);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    vi.stubGlobal('fetch', async (url) => {
      expect(String(url)).toContain('live-02/after.jpg');
      const bytes = bundled('live-02');
      return { ok: true, status: 200, blob: async () => new Blob([bytes]) };
    });

    const raw = bundled('live-02');
    expect((await readExif(raw)).capturedAt).toBeNull();

    const photo = await loadSampleAfter('live-02');
    const sent = Buffer.from(photo.base64, 'base64');
    expect(photo.mimeType).toBe('image/jpeg');
    expect(sent.length).toBe(raw.length);
    expect((await readExif(sent)).capturedAt).toBe('2027-01-05T09:30:15.000Z');
    expect(await dhash(sent)).toBe(await dhash(raw));
  });
});
