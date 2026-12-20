import { describe, it, expect } from 'vitest';
import { Jimp, JimpMime } from 'jimp';
import { sideBySide } from '../src/pipeline/image.js';
import { renderEvidenceCard, recurrenceNote, cardLayout, printRect, loadCardFonts, formatWhen, modelName, certaintyWord, VERDICT_STYLE, CARD_COLORS, FLAG_TEXT, PHOTO_STOP, photoStop, planReasons, insetToPhoto } from '../src/pipeline/card.js';
import { FLAGS } from '../src/contracts.js';
import * as forensics from '../src/pipeline/forensics.js';
import { cpuClock, scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md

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
describe('evidence card', { timeout: scaled(30000) }, () => {
  for (const verdict of ['pass', 'fail', 'uncertain']) {
    it(`renders a ${verdict} card with every optional field, under 2 MB`, async () => {
      const [before, after] = await Promise.all([photo({ seed: 3 }), photo({ seed: 5, w: 1200, h: 1600 })]);
      const cpu = cpuClock();
      const png = await sideBySide({ before, after, ...full(verdict) });
      const ms = cpu();
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(png.length).toBeLessThan(2 * 1024 * 1024);
      expect(ms).toBeLessThan(20000); // CPU time, so a busy machine does not count against it; measured ~0.8-1.0 s
      const img = await Jimp.fromBuffer(png);
      const L = cardLayout();
      expect([img.bitmap.width, img.bitmap.height]).toEqual([L.width, L.height]);
      const style = VERDICT_STYLE[verdict];
      // v2: no full-width verdict slab. The top of the card is white; the verdict is the review stamp.
      expect(near(rgba(img, L.width - 8, 8), [255, 255, 255], 3)).toBe(true);
      const S = L.stamp;
      const midY = S.y + Math.round(S.h / 2);
      // Double rule in the verdict ink (outer 4px, 6px gap in the wash, inner 2px), wash body.
      expect(near(rgba(img, S.x + 1, midY), hexRgb(style.ink), 3)).toBe(true);
      expect(near(rgba(img, S.x + 7, midY), hexRgb(style.wash), 3)).toBe(true);
      expect(near(rgba(img, S.x + 11, midY), hexRgb(style.ink), 3)).toBe(true);
      expect(near(rgba(img, S.x + S.w - 16, S.y + 16), hexRgb(style.wash), 3)).toBe(true);
      // The verdict word is set in graphite inside the stamp.
      expect(countNear(img, { x: S.x + 70, y: S.y + 30, w: 300, h: 70 }, hexRgb(CARD_COLORS.graphite), 40)).toBeGreaterThan(400);
      // After print carries a verdict-ink role rule; before print a blueline-ink rule (6px, on the print).
      expect(near(rgba(img, L.slots[1].x + Math.round(L.slots[1].w / 2), L.slots[1].y + 2), hexRgb(style.ink), 3)).toBe(true);
      expect(near(rgba(img, L.slots[0].x + Math.round(L.slots[0].w / 2), L.slots[0].y + 2), hexRgb(CARD_COLORS.bluelineInk), 3)).toBe(true);
      // The sheet behind the prints is vellum.
      expect(near(rgba(img, L.sheet.x + 6, L.sheet.y + Math.round(L.sheet.h / 2)), hexRgb(CARD_COLORS.vellum), 3)).toBe(true);
      // The after-photo mark is drawn in the on-photo verdict colour.
      expect(countNear(img, L.slots[1], hexRgb(style.mark), 30)).toBeGreaterThan(150);
      // Text was drawn in the punch list, the reasons and the footer.
      const cols = L.columns;
      expect(countNear(img, { x: cols.checks.x, y: L.infoTop, w: cols.checks.w, h: 200 }, hexRgb(CARD_COLORS.graphite), 60)).toBeGreaterThan(800);
      expect(countNear(img, { x: cols.why.x, y: L.infoTop, w: cols.why.w, h: 200 }, hexRgb(CARD_COLORS.graphite), 60)).toBeGreaterThan(800);
      expect(countNear(img, { x: 1200, y: L.footerTop + 8, w: 360, h: 40 }, hexRgb(CARD_COLORS.graphite), 60)).toBeGreaterThan(100);
    });
  }

  it('renders without any optional fields (legacy call: verdict string, no boxes)', async () => {
    const [before, after] = await Promise.all([photo({ w: 640, h: 480 }), photo({ w: 480, h: 640, seed: 9 })]);
    for (const verdict of ['pass', 'fail', 'uncertain', undefined, null, { verdict: 'nonsense' }]) {
      const png = await sideBySide({ before, after, verdict });
      const img = await Jimp.fromBuffer(png);
      const kind = typeof verdict === 'string' ? verdict : 'uncertain';
      const S = cardLayout().stamp;
      expect(near(rgba(img, S.x + 1, S.y + Math.round(S.h / 2)), hexRgb(VERDICT_STYLE[kind].ink), 3)).toBe(true);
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
    // Narrow cards stack the reasons under the stamp and punch list; nothing runs off the card.
    expect(L.columns.why.y).toBeGreaterThan(L.stamp.y + L.stamp.h);
    expect(L.columns.checks.x + L.columns.checks.w).toBeLessThanOrEqual(L.width - L.margin);
    expect(L.footerTop + 60).toBe(L.height);
  });

  it('lays the prints on the sheet with contain, never cropping the photo', () => {
    const L = cardLayout();
    const s = L.slots[0];
    expect(printRect(s, 1600, 1200)).toEqual({ x: s.x, y: s.y, w: s.w, h: s.h }); // 4:3 fills the slot
    const portrait = printRect(s, 1200, 1600);
    expect(portrait.h).toBe(s.h);
    expect(portrait.x - s.x).toBe(Math.floor((s.w - portrait.w) / 2));
    // Both slots and the stamp sit inside the card margins; the stamp stays within the v2 size range.
    for (const r of [...L.slots, L.stamp]) expect(r.x + r.w).toBeLessThanOrEqual(L.width - L.margin);
    expect(L.stamp.w).toBeGreaterThanOrEqual(520);
    expect(L.stamp.w).toBeLessThanOrEqual(880);
  });

  it('says certainty in words first, as the panel does', () => {
    expect(certaintyWord(91)).toBe('Sure');
    expect(certaintyWord(72)).toBe('Fairly sure');
    expect(certaintyWord(40)).toBe('Unsure');
    expect(certaintyWord(null)).toBeNull();
    expect(certaintyWord('x')).toBeNull();
  });

  it('falls back to the pixel font when vector type is unavailable', async () => {
    const beforeImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
    const afterImg = new Jimp({ width: 300, height: 400, color: 0x888888ff });
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', vectorText: false, ...full('pass') });
    const img = await Jimp.fromBuffer(png);
    const S = cardLayout().stamp;
    // The pixel font still sets the verdict word in the stamp and the key in the title line.
    expect(countNear(img, { x: S.x + 70, y: S.y + 30, w: 300, h: 70 }, hexRgb(CARD_COLORS.graphite), 10)).toBeGreaterThan(400);
    expect(countNear(img, { x: 40, y: 20, w: 160, h: 50 }, hexRgb(CARD_COLORS.graphite), 10)).toBeGreaterThan(200);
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

  it('keeps the punch list and reasons inside the card margin', async () => {
    const beforeImg = new Jimp({ width: 400, height: 300, color: 0xffffffff });
    const afterImg = new Jimp({ width: 400, height: 300, color: 0xffffffff });
    const f = full('pass');
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', ...f, beforeBoxes: [], afterBoxes: [] });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout();
    let right = 0;
    for (let y = L.infoTop + 40; y < L.infoTop + L.stamp.h; y++) {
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
  it('a question that was never asked is a grey row, not an amber Unsure (panel rule)', async () => {
    const GREY = 0x888888ff;
    const L = cardLayout();
    const C1 = L.columns.checks;
    const amberIn = (img) => countNear(img, { x: C1.x, y: L.infoTop, w: C1.w, h: L.stamp.h }, hexRgb(VERDICT_STYLE.uncertain.text), 20);
    const render = async (verdict, answers = null) => {
      const beforeImg = new Jimp({ width: 1000, height: 750, color: GREY });
      const afterImg = new Jimp({ width: 1000, height: 750, color: GREY });
      return Jimp.fromBuffer(await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', verdict, answers, createdAt: '2026-12-17T10:42:00Z' }));
    };
    const pass = { verdict: 'pass', confidence: 91, samePlace: 'yes', defectResolved: 'yes', claimSupported: 'uncertain', flags: [], model: 'claude-opus-5-5' };
    // A real "Unsure" from the model stays amber.
    expect(amberIn(await render(pass))).toBeGreaterThan(50);
    // No resolution comment: never asked, from the verdict or from the answers effects.js passes.
    expect(amberIn(await render({ ...pass, analysis: { unanswered: { claimSupported: 'no-comment' } } }))).toBe(0);
    expect(amberIn(await render(pass, { samePlace: 'yes', defectResolved: 'yes', claimSupported: 'uncertain', unanswered: { claimSupported: 'no-comment' } }))).toBe(0);
  });

  describe('a photo check that stopped the run (#104)', () => {
    const stopped = (flag) => ({
      issueKey: 'FAC-134',
      summary: 'Broken tile at goods-in doorway',
      beforeBoxes: [{ box: { x1: 300, y1: 300, x2: 700, y2: 650 }, color: 'red', label: 'broken tile' }],
      // Never drawn: a set-aside print carries no verdict marks.
      afterBoxes: [{ box: { x1: 300, y1: 300, x2: 700, y2: 650 }, color: 'red', label: 'still visible' }],
      verdict: {
        verdict: 'fail',
        confidence: 95,
        samePlace: 'uncertain',
        defectResolved: 'uncertain',
        claimSupported: 'uncertain',
        reasons: ['The after photo is already attached to FAC-103.'],
        flags: [flag],
        model: 'none',
        createdAt: '2026-12-17T10:42:00Z',
      },
    });
    const GREY = 0x888888ff;
    const render = async (flag, kind = 'fail') => {
      const beforeImg = new Jimp({ width: 1000, height: 750, color: GREY });
      const afterImg = new Jimp({ width: 1000, height: 750, color: GREY });
      const png = await renderEvidenceCard({ beforeImg, afterImg, kind, ...stopped(flag) });
      return Jimp.fromBuffer(png);
    };
    const reuse = { code: 'after_reused_from_other_issue', hard: true, detail: 'The after photo is already attached to FAC-103.' };

    for (const flag of [
      reuse,
      { code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' },
      { code: 'after_captured_before_ticket', hard: true, detail: 'The after photo was taken 3 days before this work item was reported.' },
      { code: 'after_captured_before_before', hard: true, detail: 'The after photo was taken 2 hours earlier than the before photo.' },
    ]) {
      it(`sets the after print aside for ${flag.code}`, async () => {
        const img = await render(flag);
        const L = cardLayout();
        const A = printRect(L.slots[1], 1000, 750);
        const B = printRect(L.slots[0], 1000, 750);
        const ink = hexRgb(VERDICT_STYLE.fail.ink);
        const midY = A.y + Math.round(A.h / 2);
        // Redline frame inside the keyline on all four sides of the after print, not on the before print.
        expect(near(rgba(img, A.x + 3, midY), ink, 6)).toBe(true);
        expect(near(rgba(img, A.x + A.w - 4, midY), ink, 6)).toBe(true);
        expect(near(rgba(img, A.x + Math.round(A.w / 2), A.y + A.h - 4), ink, 6)).toBe(true);
        expect(near(rgba(img, B.x + 3, B.y + Math.round(B.h / 2)), ink, 40)).toBe(false);
        // The scrim dims the after print (~0.35); the before print is untouched.
        const [ar] = rgba(img, A.x + Math.round(A.w / 2), midY);
        const [br] = rgba(img, B.x + Math.round(B.w / 2), B.y + Math.round(B.h / 2));
        expect(br).toBe(0x88);
        expect(ar).toBeLessThan(0x88 - 30);
        expect(ar).toBeGreaterThan(0x88 - 70);
        // The callout tag in the top-left corner is filled with the fail mark colour, and the mark
        // that the after boxes would have drawn is not there (no mark colour below the tag area).
        const mark = hexRgb(VERDICT_STYLE.fail.mark);
        expect(countNear(img, { x: A.x, y: A.y, w: 360, h: 80 }, mark, 12)).toBeGreaterThan(3000);
        expect(countNear(img, { x: A.x, y: A.y + 140, w: A.w, h: A.h - 140 }, mark, 30)).toBe(0);
        // The caption legend carries the same tag swatch at the print's right edge.
        expect(countNear(img, { x: A.x + A.w - 360, y: L.captionTop - 6, w: 360, h: 40 }, mark, 12)).toBeGreaterThan(300);
        // The three answer rows are gone: no amber "Unsure" glyphs or words in the punch list, and
        // nothing is drawn below the muted "Visual check: not needed" row.
        const C1 = L.columns.checks;
        expect(countNear(img, { x: C1.x, y: L.infoTop, w: C1.w, h: L.stamp.h }, hexRgb(VERDICT_STYLE.uncertain.text), 20)).toBe(0);
        expect(countNear(img, { x: C1.x, y: L.infoTop + 140, w: C1.w, h: 80 }, hexRgb(CARD_COLORS.textSubtlest), 20)).toBeGreaterThan(150);
        let inked = 0;
        for (let y = L.infoTop + 240; y < L.infoTop + L.stamp.h; y++) for (let x = C1.x; x < C1.x + C1.w; x++) if (!near(rgba(img, x, y), [255, 255, 255], 8)) inked++;
        expect(inked).toBe(0);
        // The footer says no visual comparison was needed even though no model is named.
        expect(countNear(img, { x: L.margin, y: L.footerTop + 10, w: 500, h: 40 }, hexRgb(CARD_COLORS.textSubtle), 30)).toBeGreaterThan(300);
      });
    }

    it('leaves a non-fail card with a hard flag, and a soft-flag fail, as they were', async () => {
      const L = cardLayout();
      const A = printRect(L.slots[1], 1000, 750);
      const ink = hexRgb(VERDICT_STYLE.fail.ink);
      const soft = await render({ code: 'gps_mismatch', hard: false, detail: '212 m apart' });
      expect(near(rgba(soft, A.x + 3, A.y + Math.round(A.h / 2)), ink, 40)).toBe(false);
      // The soft-flag fail keeps its answer rows (amber "Unsure" here) and its after mark.
      expect(countNear(soft, { x: L.columns.checks.x, y: L.infoTop, w: L.columns.checks.w, h: L.stamp.h }, hexRgb(VERDICT_STYLE.uncertain.text), 20)).toBeGreaterThan(50);
      expect(countNear(soft, L.slots[1], hexRgb(VERDICT_STYLE.fail.mark), 30)).toBeGreaterThan(150);
      const unsure = await render(reuse, 'uncertain');
      expect(near(rgba(unsure, A.x + 3, A.y + Math.round(A.h / 2)), ink, 40)).toBe(false);
      // A reviewer override to pass on a hard-flag run is not set aside either.
      const passed = await render(reuse, 'pass');
      expect(near(rgba(passed, A.x + 3, A.y + Math.round(A.h / 2)), ink, 40)).toBe(false);
    });

    it('drops the tag under the role tag on a portrait after print instead of cutting its words', async () => {
      const beforeImg = new Jimp({ width: 1000, height: 750, color: GREY });
      const afterImg = new Jimp({ width: 600, height: 800, color: GREY });
      const flag = { code: 'after_identical_to_before', hard: true, detail: 'The after photo is the same picture as the before photo.' };
      const img = await Jimp.fromBuffer(await renderEvidenceCard({ beforeImg, afterImg, kind: 'fail', ...stopped(flag) }));
      const A = printRect(cardLayout().slots[1], 600, 800);
      const mark = hexRgb(VERDICT_STYLE.fail.mark);
      // Nothing beside the "After" role tag; the whole tag sits on the next row.
      expect(countNear(img, { x: A.x, y: A.y + 20, w: A.w, h: 34 }, mark, 12)).toBe(0);
      const row = { x: A.x, y: A.y + 70, w: A.w, h: 34 };
      expect(countNear(img, row, mark, 12)).toBeGreaterThan(6000);
      // The tag's right end is well past where a cut-off "Same as the be..." would stop.
      let right = 0;
      for (let x = A.x; x < A.x + A.w; x++) if (near(rgba(img, x, A.y + 74), mark, 12)) right = x;
      expect(right - A.x).toBeGreaterThan(300);
    });

    it('reads the tag, glyph, sentence and other work item from the flag', () => {
      const line = (f) => ({ code: f.code, hard: f.hard, text: FLAG_TEXT[f.code], detail: f.detail ?? '' });
      expect(photoStop([line(reuse)], 'fail')).toEqual({
        glyph: 'stack',
        tag: 'Reused photo',
        code: 'after_reused_from_other_issue',
        full: 'The after photo is already attached to FAC-103.',
        note: 'Also attached to FAC-103',
      });
      // Older verdicts carry only the key as the detail.
      expect(photoStop([line({ ...reuse, detail: 'FAC-103' })], 'fail')).toMatchObject({ full: 'The after photo is already attached to FAC-103.', note: 'Also attached to FAC-103' });
      expect(photoStop([line({ ...reuse, detail: '' })], 'fail')).toMatchObject({ full: 'Reused photo.', note: null });
      expect(photoStop([line({ code: 'after_captured_before_ticket', hard: true })], 'fail')).toMatchObject({ glyph: 'clock', tag: 'Taken before the report', note: null });
      expect(photoStop([line({ code: 'after_identical_to_before', hard: true })], 'fail')).toMatchObject({ glyph: 'stack', tag: 'Same as the before photo' });
      // Taken earlier than the before photo is not the same check as taken before the report: the tag says which.
      expect(photoStop([line({ code: 'after_captured_before_before', hard: true })], 'fail')).toMatchObject({ glyph: 'clock', tag: 'Taken before the before photo', full: 'Taken before the before photo.' });
      expect(PHOTO_STOP.after_captured_before_before.tag).not.toBe(PHOTO_STOP.after_captured_before_ticket.tag);
      expect(photoStop([line(reuse)], 'uncertain')).toBeNull();
      expect(photoStop([line({ code: 'no_exif', hard: false })], 'fail')).toBeNull();
      // Every hard flag code in the contract has a tag.
      for (const f of Object.values(FLAGS).filter((x) => x.hard)) expect(PHOTO_STOP[f.code], f.code).toBeTruthy();
    });
  });

  it('words the "Came back" note with at most two keys, then "+n more"', () => {
    const say = (r) => recurrenceNote(r).map((x) => x.text).join('');
    const keys = (r) => recurrenceNote(r).filter((x) => x.key).map((x) => x.text);
    expect(recurrenceNote([])).toBeNull();
    expect(recurrenceNote(null)).toBeNull();
    expect(say([{ issueKey: 'FAC-104', distance: 6 }])).toBe('Came back. Closed as fixed before in FAC-104.');
    expect(say(['FAC-104', 'FAC-88'])).toBe('Came back. Closed as fixed before in FAC-104 and FAC-88.');
    expect(say(['FAC-104', 'FAC-88', 'FAC-61', { issueKey: 'FAC-40' }, 'FAC-104'])).toBe('Came back. Closed as fixed before in FAC-104, FAC-88 +2 more.');
    expect(keys(['FAC-104', 'FAC-88', 'FAC-61'])).toEqual(['FAC-104', 'FAC-88']); // only keys take the redline ink
  });

  it('#457 earlier work items that may not be named are each counted in the "Came back" note', () => {
    const say = (r, max) => recurrenceNote(r, max).map((x) => x.text).join('');
    const keys = (r) => recurrenceNote(r).filter((x) => x.key).map((x) => x.text);
    // No key may be named: the note says how many there are, in plain ink.
    expect(say([{ unnamed: 1 }])).toBe('Came back. Closed as fixed before in another work item.');
    expect(say([{ unnamed: 3 }])).toBe('Came back. Closed as fixed before in 3 other work items.');
    expect(keys([{ unnamed: 3 }])).toEqual([]);
    // Next to keys, each unnamed work item is one of the "+n more".
    expect(say(['FAC-104', { unnamed: 1 }])).toBe('Came back. Closed as fixed before in FAC-104 +1 more.');
    expect(say(['FAC-104', 'FAC-88', { unnamed: 2 }])).toBe('Came back. Closed as fixed before in FAC-104, FAC-88 +2 more.');
    expect(say(['FAC-104', 'FAC-88', 'FAC-61', { unnamed: 2 }])).toBe('Came back. Closed as fixed before in FAC-104, FAC-88 +3 more.');
    expect(say(['FAC-104', 'FAC-88', { unnamed: 2 }], 1)).toBe('Came back. Closed as fixed before in FAC-104 +3 more.');
    // An entry that carries no count changes nothing.
    expect(say(['FAC-104', { unnamed: 0 }, { unnamed: 'x' }, {}])).toBe('Came back. Closed as fixed before in FAC-104.');
    expect(recurrenceNote([{ unnamed: 0 }])).toBeNull();
  });

  it('a card for a problem that came back carries the note on the title line, the only redline in the header', async () => {
    const L = cardLayout();
    const band = { x: L.width / 2, y: 0, w: L.width / 2 - L.margin, h: L.header.h };
    const redline = hexRgb(CARD_COLORS.redline);
    const render = async (extra) => {
      const beforeImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
      const afterImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
      return Jimp.fromBuffer(await renderEvidenceCard({ beforeImg, afterImg, kind: 'pass', ...full('pass'), ...extra }));
    };
    const plain = await render({});
    const back = await render({ recurrenceOf: [{ issueKey: 'FAC-104', distance: 6 }] });
    expect(CARD_COLORS.redline).toBe('#be1e3a');
    expect(countNear(plain, band, redline, 30)).toBe(0);
    // The 2px ring, the loop glyph and the key are inked in redline, inside the unchanged 88px band.
    expect(countNear(back, band, redline, 30)).toBeGreaterThan(300);
    expect(countNear(back, { x: 0, y: L.header.h, w: L.width, h: 8 }, redline, 30)).toBe(0);
    expect([back.bitmap.width, back.bitmap.height]).toEqual([L.width, L.height]);
    // The ring is white inside: its centre (right-aligned, before the text) is not redline.
    let ringLeft = L.width;
    for (let x = band.x; x < L.width - L.margin; x++) for (let y = 20; y < 80; y++) if (near(rgba(back, x, y), redline, 30)) ringLeft = Math.min(ringLeft, x);
    expect(ringLeft).toBeLessThan(L.width - L.margin - 400);
    // Below the header, the cards are the same picture.
    const tail = (img) => { const d = img.bitmap.data; return d.subarray(L.header.h * L.width * 4); };
    expect(Buffer.compare(Buffer.from(tail(plain)), Buffer.from(tail(back)))).toBe(0);
  });

  it('the note still fits with the pixel-font fallback', async () => {
    const beforeImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
    const afterImg = new Jimp({ width: 400, height: 300, color: 0x777777ff });
    const png = await renderEvidenceCard({ beforeImg, afterImg, kind: 'fail', vectorText: false, ...full('fail'), recurrenceOf: ['FAC-104', 'FAC-88', 'FAC-61'] });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout();
    expect(countNear(img, { x: L.margin, y: 0, w: L.width - 2 * L.margin, h: L.header.h }, hexRgb(CARD_COLORS.redline), 30)).toBeGreaterThan(100);
  });
});
