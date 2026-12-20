/**
 * Calibrates the "Line up photos" confidence (static/shared/register.js, GOOD_REGISTRATION) against the
 * photographic sample pairs the audit page and the panel mocks show (static/audit/public/sample).
 *
 * The photos are decoded the way the browser does it (registerPhotos.js): reduced to a 320px edge, then
 * luminance. Expectations, by the scenario in sample/manifest.json:
 *  - pass, fail, recurrence, identical: the same spot from roughly the same place, so they line up with good
 *    confidence (the ceiling damp patch in history-06, issue #32, was shot a step closer and must line up too);
 *  - reused, uncertain (a different place or an unusable photo) and every before paired with another ticket's after:
 *    below the threshold, so the evidence view shows them as taken.
 *
 * Known limits, kept explicit so a change in behaviour is noticed:
 *  - history-07 (wrong place): the neighbouring tile of the same floor, shot with the same framing. The tile grid
 *    lines up for real and only the asset plate differs, which pixel registration cannot read; the asset-tag check
 *    in the verifier flags it. The fit is close to "no change", so lining up moves the photo only slightly.
 *  - live-07 (pass): the after photo is shot from a different height, so the floor's perspective changes; the best
 *    similarity fit lands one tile off. Its confidence must stay low so the photos are shown as taken instead of
 *    lined up wrongly.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp } from 'jimp';
import { beforeAll, describe, expect, it } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { GOOD_REGISTRATION, grayFromRGBA, register } from '../static/shared/register.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'audit', 'public');
const manifest = JSON.parse(readFileSync(join(publicDir, 'sample', 'manifest.json'), 'utf8'));

const LINE_UP = new Set(['pass', 'fail', 'recurrence', 'identical']);
const KEEP_AS_TAKEN = new Set(['reused', 'uncertain', 'wrong-place']);
const ALIASES = { 'history-07': 'neighbouring tile of the same floor', 'live-07': 'floor perspective, one tile off' };

async function gray(rel) {
  const img = await Jimp.read(join(publicDir, rel));
  const k = Math.min(1, 320 / Math.max(img.bitmap.width, img.bitmap.height));
  img.resize({ w: Math.round(img.bitmap.width * k), h: Math.round(img.bitmap.height * k) });
  const { data, width, height } = img.bitmap;
  return { data: grayFromRGBA(data, width, height), width, height };
}

const photos = new Map();
const results = new Map();

beforeAll(async () => {
  for (const c of manifest.cases) photos.set(c.id, { before: await gray(c.before), after: await gray(c.after) });
  for (const c of manifest.cases) results.set(c.id, register(photos.get(c.id).before, photos.get(c.id).after));
}, scaled(120000));

describe('photo registration on the photographic sample pairs', () => {
  it('has the scenarios this calibration relies on', () => {
    const scenarios = new Set(manifest.cases.map((c) => c.scenario));
    for (const s of ['pass', 'fail', 'reused', 'uncertain', 'wrong-place']) expect(scenarios.has(s)).toBe(true);
  });

  for (const c of manifest.cases) {
    if (LINE_UP.has(c.scenario) && !ALIASES[c.id]) {
      it(`${c.id} (${c.scenario}) lines up with good confidence`, () => {
        const r = results.get(c.id);
        expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
        // A real repair visit: a step or two either way, a slight turn. Never a wild transform.
        expect(r.transform.scale).toBeGreaterThan(0.72);
        expect(r.transform.scale).toBeLessThan(1.3);
        expect(Math.abs((r.transform.rotation * 180) / Math.PI)).toBeLessThan(5);
      });
    } else if (KEEP_AS_TAKEN.has(c.scenario) && !ALIASES[c.id]) {
      it(`${c.id} (${c.scenario}) is not lined up`, () => {
        expect(results.get(c.id).confidence).toBeLessThan(GOOD_REGISTRATION);
      });
    }
  }

  it('the issue #32 ceiling patch (history-06, shot a step closer) lines up and keeps its real growth', () => {
    const r = results.get('history-06');
    expect(r.confidence).toBeGreaterThanOrEqual(GOOD_REGISTRATION);
    // The after photo is closer, so its content is drawn smaller to land on the before photo.
    expect(r.transform.scale).toBeLessThan(0.85);
  });

  it('known grid aliases stay documented: history-07 barely moves, live-07 is not lined up', () => {
    const wrongPlace = results.get('history-07').transform;
    expect(Math.abs(wrongPlace.scale - 1)).toBeLessThan(0.06);
    expect(Math.hypot(wrongPlace.tx, wrongPlace.ty)).toBeLessThan(0.05);
    expect(results.get('live-07').confidence).toBeLessThan(GOOD_REGISTRATION);
  });

  it("a before photo paired with another ticket's after photo is never lined up", () => {
    const ids = manifest.cases.map((c) => c.id);
    let worst = 0;
    for (let i = 0; i < ids.length; i += 3) {
      const j = (i + 5) % ids.length;
      const r = register(photos.get(ids[i]).before, photos.get(ids[j]).after);
      worst = Math.max(worst, r.confidence);
    }
    expect(worst).toBeLessThan(GOOD_REGISTRATION);
  }, scaled(60000));
});
