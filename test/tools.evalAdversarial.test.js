import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import exifr from 'exifr';
import { CASES, EXPECTED, NEEDS_REAL_PHOTOS, SAMPLE_DIR, caseMeta, main, orientationExifSegment, withOnlyExif } from '../tools/eval-adversarial/make.mjs';
import { loadCases } from '../tools/lib/cases.mjs';

describe('tools/eval-adversarial/make', () => {
  it('has unique, well-formed cases that only use sample photos that exist', () => {
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
    for (const c of CASES) {
      expect(c.name).toMatch(/^gen-\d{2}[a-z]?-[a-z0-9-]+$/);
      expect(EXPECTED).toContain(c.expected);
      for (const ref of [c.before, c.after]) expect(existsSync(path.join(SAMPLE_DIR, `${ref}.jpg`)), `${c.name}: ${ref}`).toBe(true);
    }
  });

  it('gives every case its own scene, so the simulated photo index cannot cross-flag two cases', () => {
    const scenes = CASES.flatMap((c) => [...new Set([c.before.split('/')[0], c.after.split('/')[0]])]);
    expect(new Set(scenes).size).toBe(scenes.length);
  });

  it('covers every #72 case it can and lists the ones that need a real photo', () => {
    const covered = new Set([...CASES.map((c) => c.issue), ...NEEDS_REAL_PHOTOS.map((n) => n.issue)]);
    for (let n = 1; n <= 15; n++) expect(covered.has(n), `#72 case ${n}`).toBe(true);
  });

  it('builds meta from the sample text with the case overrides on top', () => {
    const c = CASES.find((x) => x.name === 'gen-13-summary-only');
    const meta = caseMeta(c, { summary: 'S', description: 'D', resolutionComment: 'R', assetTag: 'T-1' });
    expect(meta).toMatchObject({ summary: 'S', description: '', resolutionComment: 'R', assetTag: 'T-1', expected: 'pass' });
    expect(meta.notes).toContain('#72 case 13');
    expect(() => caseMeta({ name: 'x', expected: 'maybe' })).toThrow(/expected must be one of/);
  });

  it('writes an EXIF block whose only tag is the orientation, and leaves the pixels alone', async () => {
    const jpeg = readFileSync(path.join(SAMPLE_DIR, 'history-10', 'before.jpg'));
    const out = withOnlyExif(jpeg, orientationExifSegment(6));
    expect((await exifr.parse(out, { translateValues: false })).Orientation).toBe(6);
    // Everything from the first quantization table on is byte-identical: only metadata changed.
    const body = (b) => b.subarray(b.indexOf(Buffer.from([0xff, 0xdb])));
    expect(body(out).equals(body(jpeg))).toBe(true);
    expect(() => orientationExifSegment(9)).toThrow(/1-8/);
    expect(() => withOnlyExif(Buffer.from('nope'), orientationExifSegment(6))).toThrow(/not a JPEG/);
  });

  it('writes folders that tools/eval.mjs can discover and run', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ghostline-adv-'));
    try {
      await main({ outDir: dir, log: () => {} });
      const found = await loadCases(dir);
      expect(found.map((c) => c.name).sort()).toEqual(CASES.map((c) => c.name).sort());
      for (const c of found) {
        expect(c.runnable, `${c.name}: ${c.error}`).toBe(true);
        expect(c.before && c.after && c.meta?.summary, c.name).toBeTruthy();
      }
      expect(found.find((c) => c.name === 'gen-12-png-transparency').after).toMatch(/after\.png$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
