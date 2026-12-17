import { describe, it, expect } from 'vitest';
import { Jimp, JimpMime } from 'jimp';
import { sideBySide } from '../src/pipeline/image.js';
import { renderEvidenceCard, cardLayout, loadCardFonts, formatWhen, modelName, VERDICT_STYLE, CARD_COLORS, FLAG_TEXT, planReasons, insetToPhoto } from '../src/pipeline/card.js';
import { FLAGS } from '../src/contracts.js';
import * as forensics from '../src/pipeline/forensics.js';

const rgba = (img, x, y) => {
  const c = img.getPixelColor(x, y);
  return [(c >>> 24) & 0xff, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff];
};
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol = 30) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

/** Noisy photo-like JPEG so size/time numbers are realistic. */
async function photo({ w = 1600, h = 1200, seed = 1 } = {}) {
  let s = seed;
  const img = new Jimp({ width: w, height: h, color: 0x808080ff });
  const d = img.bitmap.data;
  for (let i = 0; i < d.length; i += 4) {
    s = (s * 16807) % 2147483647;
    const v = 110 + (s % 60);
    d[i] = v;
    d[i + 1] = v + 5;
    d[i + 2] = v + 9;
  }
  return img.getBuffer(JimpMime.jpeg, { quality: 85 });
}

/** Counts pixels in a rectangle whose colour is within `tol` of `rgb`. */
function countNear(img, { x, y, w, h }, rgb, tol = 40) {
  let n = 0;
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (near(rgba(img, xx, yy), rgb, tol)) n++;
  return n;
}

const full = (verdict) => ({
  issueKey: 'FAC-128',
  summary: 'Oil leak under compressor 3',
  beforeAt: '2026-12-03T09:14:00Z',
  afterAt: '2026-12-17T10:31:00Z',
  beforeBoxes: [{ box: { x1: 300, y1: 300, x2: 700, y2: 650 }, color: 'red', label: 'oil leak' }],
  afterBoxes: [{ box: { x1: 300, y1: 300, x2: 700, y2: 650 }, color: { pass: 'green', fail: 'red', uncertain: 'amber' }[verdict], label: 'region' }],
  verdict: {
    verdict,
    confidence: 87,
    samePlace: 'yes',
    defectResolved: verdict === 'pass' ? 'yes' : verdict === 'fail' ? 'no' : 'uncertain',
    claimSupported: 'uncertain',
    reasons: ['A long reason that has to wrap over more than one line because it explains in detail what the model saw in both photos.', 'Second reason'],
    flags: verdict === 'pass' ? [] : [{ code: 'gps_mismatch', hard: false, detail: '212 m apart' }, { code: 'after_reused_from_other_issue', hard: true }],
    model: 'claude-opus-5-5',
    createdAt: '2026-12-17T10:42:00Z',
  },
});

// Rendering decodes and encodes full-size images: give CI under load room (measured 0.3-0.9 s each).
describe('evidence card', { timeout: 30000 }, () => {
  for (const verdict of ['pass', 'fail', 'uncertain']) {
    it(`renders a ${verdict} card with every optional field, under 2 MB`, async () => {
      const [before, after] = await Promise.all([photo({ seed: 3 }), photo({ seed: 5, w: 1200, h: 1600 })]);
      const t0 = Date.now();
      const png = await sideBySide({ before, after, ...full(verdict) });
      const ms = Date.now() - t0;
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(png.length).toBeLessThan(2 * 1024 * 1024);
      expect(ms).toBeLessThan(10000); // generous for CI; measured ~0.3-0.9 s locally
      const img = await Jimp.fromBuffer(png);
      const L = cardLayout();
      expect([img.bitmap.width, img.bitmap.height]).toEqual([L.width, L.height]);
      // Header band in the verdict fill, with on-fill type (the stamp) drawn into it.
      const style = VERDICT_STYLE[verdict];
      expect(near(rgba(img, L.width - 4, 4), hexRgb(style.fill), 3)).toBe(true);
      expect(countNear(img, { x: 40, y: 20, w: 400, h: 96 }, hexRgb(style.onFill), 40)).toBeGreaterThan(400);
      // After photo carries a verdict-colour top rule; before photo a blueline-ink rule.
      expect(near(rgba(img, L.slots[1].x + 10, L.slots[1].y + 1), hexRgb(style.fill), 3)).toBe(true);
      expect(near(rgba(img, L.slots[0].x + 10, L.slots[0].y + 1), hexRgb(CARD_COLORS.bluelineInk), 3)).toBe(true);
      // The after-photo mark is drawn in the on-photo verdict colour.
      expect(countNear(img, L.slots[1], hexRgb(style.mark), 30)).toBeGreaterThan(150);
      // Text was drawn in the info section and footer (graphite ink on white / vellum).
      expect(countNear(img, { x: 40, y: L.infoTop, w: 1520, h: 180 }, hexRgb(CARD_COLORS.graphite), 60)).toBeGreaterThan(1500);
      expect(countNear(img, { x: 1200, y: L.footerTop + 8, w: 360, h: 40 }, hexRgb(CARD_COLORS.graphite), 60)).toBeGreaterThan(100);
    });
  }

  it('renders without any optional fields (legacy call: verdict string, no boxes)', async () => {
    const [before, after] = await Promise.all([photo({ w: 640, h: 480 }), photo({ w: 480, h: 640, seed: 9 })]);
    for (const verdict of ['pass', 'fail', 'uncertain', undefined, null, { verdict: 'nonsense' }]) {
      const png = await sideBySide({ before, after, verdict });
      const img = await Jimp.fromBuffer(png);
      const kind = typeof verdict === 'string' ? verdict : 'uncertain';
      expect(near(rgba(img, img.bitmap.width - 4, 4), hexRgb(VERDICT_STYLE[kind].fill), 3)).toBe(true);
    }
  });

  it('honours the legacy panel size options and ignores bad boxes', async () => {
    const [before, after] = await Promise.all([photo({ w: 640, h: 480 }), photo({ w: 640, h: 480, seed: 2 })]);
    const png = await sideBySide({
      before,
      after,
      verdict: 'fail',
      panelHeight: 300,
      maxPanelWidth: 500,
      beforeBoxes: [null, { box: { x1: 1, y1: 1, x2: 1, y2: 1 } }, { box: { x1: 'a' } }],
      afterBoxes: [{ x1: 10, y1: 10, x2: 200, y2: 200 }],
    });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout({ slotW: 500, slotH: 300 });
    expect([img.bitmap.width, img.bitmap.height]).toEqual([L.width, L.height]);
  });

  it('falls back to the pixel font when vector type is unavailable', async () => {
    const beforeImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
    const afterImg = new Jimp({ width: 300, height: 400, color: 0x888888ff });
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', vectorText: false, ...full('pass') });
    const img = await Jimp.fromBuffer(png);
    expect(countNear(img, { x: 40, y: 20, w: 400, h: 96 }, [255, 255, 255], 10)).toBeGreaterThan(400);
  });

  it('loads the inlined Barlow fonts once', async () => {
    const a = await loadCardFonts();
    const b = await loadCardFonts();
    expect(a).toBe(b);
    expect(Object.keys(a).sort()).toEqual(['body', 'display', 'strong']);
  });

  it('formats times and model names for people', () => {
    expect(formatWhen('2026-12-17T10:42:00Z')).toBe('17 Dec 2026, 10:42 UTC');
    expect(formatWhen('garbage')).toBeNull();
    expect(formatWhen(null)).toBeNull();
    expect(modelName('claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(modelName('claude-sonnet-5-5-20261201')).toBe('Claude Sonnet 5.5');
    expect(modelName('gpt-x')).toBe('gpt-x');
  });

  it('says camera time, not UTC, for EXIF times without an offset tag', () => {
    expect(formatWhen('2026-12-17T09:30:00Z', { zoned: false })).toBe('17 Dec 2026, 09:30 (camera time)');
    expect(formatWhen('2026-12-17T09:30:00Z', { zoned: true })).toBe('17 Dec 2026, 09:30 UTC');
  });

  it('has a plain sentence for every forensic flag code', () => {
    const codes = [...Object.values(FLAGS), ...Object.values(forensics).filter((v) => v && typeof v === 'object' && typeof v.code === 'string')].map((f) => f.code);
    expect(codes).toContain('after_similar_to_other_issue');
    for (const c of codes) expect(FLAG_TEXT[c], c).toBeTruthy();
  });

  it('never drops a reason silently: overflow is counted for an "and N more" note', () => {
    // 1 "px" per character, 10-character lines.
    const wrap = (t, w, n) => {
      const out = [];
      for (let i = 0; i < t.length && out.length < n; i += w) out.push(t.slice(i, i + w));
      return out;
    };
    const opts = { width: 10, avail: 5 * 30 + 6, lineH: 30, gap: 8, wrap };
    expect(planReasons(['a'.repeat(30), 'b'.repeat(5)], opts)).toEqual({ drawn: [['A' + 'a'.repeat(9), 'a'.repeat(10), 'a'.repeat(10)], ['B' + 'b'.repeat(4)]], more: 0 });
    const r = planReasons(['a'.repeat(30), 'b'.repeat(10), 'c'.repeat(10), 'd'.repeat(10)], opts);
    expect(r.more).toBeGreaterThan(0);
    expect(r.drawn.length + r.more).toBe(4);
    const used = r.drawn.reduce((h, l, i) => h + l.length * 30 + (i ? 8 : 0), 0);
    expect(used + 30).toBeLessThanOrEqual(opts.avail); // the note keeps its line
  });

  it('insets marks so their stroke stays inside the photo', () => {
    const photo = { x1: 100, y1: 200, x2: 500, y2: 500 };
    expect(insetToPhoto({ x1: 100, y1: 200, x2: 500, y2: 500 }, photo, 4)).toEqual({ x1: 104, y1: 204, x2: 496, y2: 496 });
    expect(insetToPhoto({ x1: 150, y1: 250, x2: 300, y2: 400 }, photo, 4)).toEqual({ x1: 150, y1: 250, x2: 300, y2: 400 });
    const tiny = insetToPhoto({ x1: 100, y1: 200, x2: 102, y2: 202 }, photo, 14);
    expect(tiny.x2 - tiny.x1).toBeGreaterThanOrEqual(8);
    expect(tiny.x1).toBeGreaterThanOrEqual(photo.x1);
  });

  it('keeps the clean-pass forensic line inside the card margin', async () => {
    const beforeImg = new Jimp({ width: 400, height: 300, color: 0xffffffff });
    const afterImg = new Jimp({ width: 400, height: 300, color: 0xffffffff });
    const f = full('pass');
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', ...f, beforeBoxes: [], afterBoxes: [] });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout();
    let right = 0;
    for (let y = L.infoTop + 40; y < L.infoTop + 176; y++) {
      for (let x = L.width - 80; x < L.width - 2; x++) if (!near(rgba(img, x, y), [255, 255, 255], 8)) right = Math.max(right, x);
    }
    expect(right).toBeLessThan(L.width - L.margin);
  });

  it('a fail verdict with only the region box draws the fail mark, not the unsure cloud', async () => {
    const { evidenceBoxes } = await import('../src/jobs/effects.js');
    const v = { verdict: 'fail', afterRegionBox: { x1: 300, y1: 300, x2: 700, y2: 650 }, remainingDefectBox: null };
    const { afterBoxes } = evidenceBoxes(v, {});
    const beforeImg = new Jimp({ width: 1000, height: 750, color: 0x777777ff });
    const afterImg = new Jimp({ width: 1000, height: 750, color: 0x777777ff });
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'fail', verdict: v, afterBoxes });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout();
    expect(countNear(img, L.slots[1], hexRgb(VERDICT_STYLE.fail.mark), 30)).toBeGreaterThan(150);
    expect(countNear(img, L.slots[1], hexRgb(VERDICT_STYLE.uncertain.mark), 30)).toBe(0);
  });
});
