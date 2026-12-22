#!/usr/bin/env node
// Renders sample evidence cards (pass / fail / uncertain, with and without the optional fields)
// to tools/out/cards/*.png and prints size + render time for each.
//
//   node tools/card/render-samples.mjs [--photos]    (--photos: use static/audit/public/sample/*)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp, JimpMime } from 'jimp';
import { sideBySide } from '../../src/pipeline/image.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'tools/out/cards');
fs.mkdirSync(out, { recursive: true });

/** A noisy "photo" (wall, pipe, stain) so PNG size is realistic, not flat colour. */
async function scene({ w = 4032, h = 3024, stain = true, seed = 1 } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const img = new Jimp({ width: w, height: h, color: 0x9aa3a8ff });
  const d = img.bitmap.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const shade = 150 + 25 * Math.sin(x / 210 + y / 330) + (rnd() - 0.5) * 34;
      let r = shade;
      let g = shade + 6;
      let b = shade + 10;
      if (y > h * 0.36 && y < h * 0.46) { r = 52 + (rnd() - 0.5) * 20; g = 110 + (rnd() - 0.5) * 20; b = 190 + (rnd() - 0.5) * 20; } // pipe
      const dx = (x - w * 0.66) / (w * 0.12);
      const dy = (y - h * 0.72) / (h * 0.13);
      if (stain && dx * dx + dy * dy < 1) { r *= 0.62; g *= 0.6; b *= 0.58; } // dark pooled oil
      d[i] = Math.max(0, Math.min(255, r));
      d[i + 1] = Math.max(0, Math.min(255, g));
      d[i + 2] = Math.max(0, Math.min(255, b));
      d[i + 3] = 255;
    }
  }
  return img.getBuffer(JimpMime.jpeg, { quality: 88 });
}

const analysed = { width: 1568, height: 1176 };
const defectBox = { x1: 880, y1: 690, x2: 1200, y2: 1000 };
const now = '2026-12-17T10:42:00Z';

async function main() {
  const usePhotos = process.argv.includes('--photos');
  let before;
  let afterFixed;
  let afterBroken;
  if (usePhotos) {
    const p = (id, f) => fs.readFileSync(path.join(root, 'static/audit/public/sample', id, f));
    before = p('history-04', 'before.jpg');
    afterFixed = p('history-04', 'after.jpg');
    afterBroken = before;
  } else {
    before = await scene({ seed: 7 });
    afterFixed = await scene({ seed: 11, stain: false, w: 3024, h: 4032 });
    afterBroken = await scene({ seed: 13 });
  }
  const sizeOf = async (buf) => {
    const i = await Jimp.fromBuffer(buf);
    return { width: i.bitmap.width, height: i.bitmap.height };
  };
  const scaleTo = async (buf) => {
    const s = await sizeOf(buf);
    const k = Math.min(1, 1568 / Math.max(s.width, s.height));
    return { width: Math.round(s.width * k), height: Math.round(s.height * k) };
  };
  const [bs, afs, abs] = await Promise.all([scaleTo(before), scaleTo(afterFixed), scaleTo(afterBroken)]);
  const sx = bs.width / analysed.width;
  const box = (b, k = sx) => ({ x1: b.x1 * k, y1: b.y1 * k, x2: b.x2 * k, y2: b.y2 * k });
  // In --photos mode the sample is 1024x768: boxes in that space, around the drip and the pooled oil.
  const photoBoxes = usePhotos
    ? { before: { x1: 250, y1: 400, x2: 610, y2: 730 }, after: { x1: 250, y1: 400, x2: 610, y2: 730 }, fail: { x1: 250, y1: 400, x2: 610, y2: 730 } }
    : null;

  const cases = {
    pass: {
      before,
      after: afterFixed,
      beforeSize: bs,
      afterSize: afs,
      beforeBoxes: [{ box: photoBoxes?.before ?? box(defectBox), color: 'red', label: 'oil leak under compressor 3' }],
      afterBoxes: [{ box: photoBoxes?.after ?? { x1: 560, y1: 820, x2: 900, y2: 1150 }, color: 'green', label: 'fixed' }],
      verdict: {
        verdict: 'pass',
        confidence: 94,
        samePlace: 'yes',
        defectResolved: 'yes',
        claimSupported: 'yes',
        reasons: [
          'The floor under compressor 3 is dry and clean; the dark pool in the before photo is gone.',
          'Same pipe run, bracket spacing and asset tag CHW-PR-112 are visible in both photos.',
          'The new gasket and clamp match the resolution comment.',
        ],
        flags: [],
        model: 'claude-opus-5-5',
        createdAt: now,
      },
      issueKey: 'FAC-128',
      summary: 'Oil leak under compressor 3, plant room B',
      beforeAt: '2026-12-03T09:14:00Z',
      afterAt: '2026-12-17T10:31:00Z',
    },
    fail: {
      before,
      after: afterBroken,
      beforeSize: bs,
      afterSize: abs,
      beforeBoxes: [{ box: photoBoxes?.before ?? box(defectBox), color: 'red', label: 'oil leak under compressor 3' }],
      afterBoxes: [{ box: photoBoxes?.fail ?? box({ x1: 900, y1: 700, x2: 1190, y2: 990 }, abs.width / analysed.width), color: 'red', label: 'still visible' }],
      verdict: {
        verdict: 'fail',
        confidence: 91,
        samePlace: 'yes',
        defectResolved: 'no',
        claimSupported: 'no',
        reasons: [
          'Oil is still pooling under the compressor in the same place and roughly the same size as before, so the leak has not been stopped.',
          'The resolution comment says the gasket was replaced, but the joint looks unchanged.',
          'Third reason that should be dropped if there is no room left in the column at all.',
        ],
        flags: [{ code: 'no_exif', hard: false, detail: "The after photo has no capture time, so Ghostline can't date it." }],
        model: 'claude-opus-5-5',
        createdAt: now,
      },
      issueKey: 'FAC-131',
      summary: 'Oil leak under compressor 3 in plant room B next to the chilled water return, reported by the night shift',
      beforeAt: '2026-12-03T09:14:00Z',
      afterAt: '2026-12-17T10:38:00Z',
    },
    uncertain: {
      before,
      after: afterFixed,
      beforeSize: bs,
      afterSize: afs,
      beforeBoxes: [{ box: photoBoxes?.before ?? box(defectBox), color: 'red', label: 'oil leak under compressor 3' }],
      afterBoxes: [{ box: photoBoxes?.after ?? { x1: 560, y1: 820, x2: 900, y2: 1150 }, color: 'amber', label: 'check' }],
      verdict: {
        verdict: 'uncertain',
        confidence: 52,
        samePlace: 'uncertain',
        defectResolved: 'yes',
        claimSupported: 'uncertain',
        reasons: ['The floor looks clean, but the after photo was taken from much further away, so the same spot cannot be confirmed.'],
        flags: [
          { code: 'gps_mismatch', hard: false, detail: 'Taken 212 m from the before photo.' },
          { code: 'low_alignment', hard: false, detail: 'Alignment 41%.' },
          { code: 'after_reused_from_other_issue', hard: true, detail: 'Matches FAC-77.' },
          { code: 'no_exif', hard: false },
        ],
        model: 'claude-opus-5-5',
        createdAt: now,
      },
      issueKey: 'FAC-140',
      summary: 'Oil leak under compressor 3',
    },
    'pass-minimal': { before, after: afterFixed, verdict: 'pass' },
    'fail-legacy': {
      before,
      after: afterBroken,
      beforeBoxes: [{ box: defectBox, color: 'red', label: 'defect' }],
      beforeSize: analysed,
      verdict: { verdict: 'fail', confidence: 88, reasons: ['Defect still visible in the after photo'] },
    },
    'uncertain-empty': { before, after: afterFixed, verdict: undefined },
  };

  for (const [name, args] of Object.entries(cases)) {
    const t0 = Date.now();
    const png = await sideBySide(args);
    const ms = Date.now() - t0;
    const img = await Jimp.fromBuffer(png);
    fs.writeFileSync(path.join(out, `${name}.png`), png);
    console.log(`${name.padEnd(16)} ${img.bitmap.width}x${img.bitmap.height}  ${(png.length / 1024).toFixed(0)} KB  ${ms} ms`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
