import { describe, it, expect } from 'vitest';
import { scaled } from './support/timing.js'; // time limits stretch on a busy machine: test/README.md
import { Jimp, JimpMime } from 'jimp';
import {
  normalize,
  crop,
  cropBoxToImage,
  clampBox,
  scaleBox,
  annotate,
  sideBySide,
  toBase64,
  toDataUrl,
  measureText,
  fitText,
  drawText,
  COLORS,
} from '../src/pipeline/image.js';
import { cardLayout, VERDICT_STYLE, CARD_COLORS } from '../src/pipeline/card.js';

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const rgba = (img, x, y) => {
  const c = img.getPixelColor(x, y);
  return [(c >>> 24) & 0xff, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff];
};
const near = (a, b, tol = 40) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

/** Grey canvas with a solid marker square of `color` at (mx, my, ms). */
async function marked({ w = 800, h = 600, mx = 500, my = 300, ms = 40, color = 0xff0000ff, mime = JimpMime.png } = {}) {
  const img = new Jimp({ width: w, height: h, color: 0x777777ff });
  for (let x = mx; x < mx + ms; x++) for (let y = my; y < my + ms; y++) img.setPixelColor(color, x, y);
  return img.getBuffer(mime);
}

describe('normalize', () => {
  it('downscales so the longest edge equals maxEdge and returns JPEG', async () => {
    const out = await normalize(await marked({ w: 2000, h: 1000 }), { maxEdge: 500 });
    expect(out).toMatchObject({ width: 500, height: 250, mimeType: 'image/jpeg' });
    expect(out.buffer.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const back = await Jimp.fromBuffer(out.buffer);
    expect(back.bitmap.width).toBe(500);
  });

  it('never upscales small images', async () => {
    const out = await normalize(await marked({ w: 300, h: 200, mx: 10, my: 10 }));
    expect([out.width, out.height]).toEqual([300, 200]);
  });

  it('flattens transparency onto white instead of black', async () => {
    const img = new Jimp({ width: 20, height: 20, color: 0x00000000 });
    const out = await normalize(await img.getBuffer(JimpMime.png));
    const back = await Jimp.fromBuffer(out.buffer);
    expect(near(rgba(back, 10, 10), [255, 255, 255], 10)).toBe(true);
  });

  it('gives a helpful error for undecodable / HEIC input', async () => {
    await expect(normalize(Buffer.from('garbage bytes here'))).rejects.toThrow(/Unsupported or corrupt/);
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(40)]);
    await expect(normalize(heic)).rejects.toThrow(/HEIC/);
    await expect(normalize(Buffer.alloc(0))).rejects.toThrow(/Empty/);
  });
});

describe('crop', () => {
  it('maps crop coordinates back to source pixels (round-trip of the marker)', async () => {
    const src = await marked({ mx: 500, my: 300, ms: 40 });
    const box = { x1: 500, y1: 300, x2: 540, y2: 340 };
    const c = await crop(src, box, { pad: 0.5, size: 256, minRegion: 0 });
    // Padded region = 80x80 around the marker, scaled to 256 => scale 3.2.
    expect(c.offset).toEqual({ x: 480, y: 280 });
    expect(c.scale).toBeCloseTo(3.2, 5);
    expect([c.width, c.height]).toEqual([256, 256]);
    // The marker's corners in crop space map back to the original box.
    const markerInCrop = { x1: (500 - 480) * 3.2, y1: (300 - 280) * 3.2, x2: (540 - 480) * 3.2, y2: (340 - 280) * 3.2 };
    expect(cropBoxToImage(markerInCrop, c)).toEqual(box);
    // And the pixel at the centre of the crop is the red marker.
    const img = await Jimp.fromBuffer(c.buffer);
    expect(near(rgba(img, 128, 128), [255, 0, 0])).toBe(true);
    expect(near(rgba(img, 5, 5), [0x77, 0x77, 0x77])).toBe(true);
  });

  it('keeps the padded region inside the image near edges', async () => {
    const src = await marked({ mx: 0, my: 0, ms: 40 });
    const c = await crop(src, { x1: 0, y1: 0, x2: 40, y2: 40 }, { pad: 0.5, size: 100, minRegion: 0 });
    expect(c.offset).toEqual({ x: 0, y: 0 });
    const back = cropBoxToImage({ x1: 0, y1: 0, x2: c.width, y2: c.height }, c);
    expect(back.x2).toBeLessThanOrEqual(800);
    expect(back.y2).toBeLessThanOrEqual(600);
  });

  it('enforces a minimum context region for tiny boxes', async () => {
    const src = await marked();
    const c = await crop(src, { x1: 510, y1: 310, x2: 514, y2: 314 }, { minRegion: 0.25, size: 300 });
    // Short edge 600 * 0.25 = 150 px region, so the scale is 300/150 = 2.
    expect(c.scale).toBeCloseTo(2, 5);
  });

  it('caps upscaling at 4x and uses the whole image when the box is null/invalid', async () => {
    const src = await marked();
    const tiny = await crop(src, { x1: 500, y1: 300, x2: 510, y2: 310 }, { pad: 0, minRegion: 0, size: 768 });
    expect(tiny.scale).toBe(4);
    const whole = await crop(src, null, { size: 400 });
    expect(whole.offset).toEqual({ x: 0, y: 0 });
    expect(whole.scale).toBeCloseTo(0.5, 5);
    expect([whole.width, whole.height]).toEqual([400, 300]);
    const bad = await crop(src, { x1: 'a', y1: 0, x2: 1, y2: 1 }, { size: 400 });
    expect(bad.offset).toEqual({ x: 0, y: 0 });
  });
});

describe('box helpers', () => {
  it('clampBox sorts, clamps and rejects degenerate boxes', () => {
    expect(clampBox({ x1: 50, y1: 60, x2: -10, y2: 900 }, 100, 100)).toEqual({ x1: 0, y1: 60, x2: 50, y2: 100 });
    expect(clampBox({ x1: 5, y1: 5, x2: 5, y2: 50 }, 100, 100)).toBeNull();
    expect(clampBox(null, 10, 10)).toBeNull();
  });
  it('scaleBox converts between pixel spaces', () => {
    expect(scaleBox({ x1: 10, y1: 20, x2: 30, y2: 40 }, { width: 100, height: 100 }, { width: 50, height: 200 })).toEqual({
      x1: 5,
      y1: 40,
      x2: 15,
      y2: 80,
    });
  });
});

describe('annotate', () => {
  it('draws a coloured rectangle outline and returns a PNG', async () => {
    const src = await marked({ mx: 0, my: 0, ms: 1 });
    const png = await annotate(src, [{ box: { x1: 100, y1: 100, x2: 300, y2: 250 }, color: 'green', label: 'Fixed' }]);
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    const img = await Jimp.fromBuffer(png);
    expect(near(rgba(img, 101, 180), COLORS.green, 5)).toBe(true); // left edge
    expect(near(rgba(img, 200, 180), [0x77, 0x77, 0x77], 5)).toBe(true); // interior untouched
    // Label tag sits above the box in the box colour.
    expect(near(rgba(img, 102, 92), COLORS.green, 5) || near(rgba(img, 104, 94), [255, 255, 255], 5)).toBe(true);
  });

  it('skips invalid boxes without throwing', async () => {
    const png = await annotate(await marked(), [null, { box: { x1: 1, y1: 1, x2: 1, y2: 1 } }]);
    expect(png.length).toBeGreaterThan(100);
  });
});

describe('sideBySide', { timeout: scaled(30000) }, () => {
  const verdictColorAt = async (verdict) => {
    const before = await marked({ w: 640, h: 480, mime: JimpMime.jpeg });
    const after = await marked({ w: 480, h: 640, color: 0x00ff00ff, mime: JimpMime.jpeg });
    const png = await sideBySide({ before, after, verdict });
    const img = await Jimp.fromBuffer(png);
    const S = cardLayout().stamp;
    return { img, stamp: rgba(img, S.x + 1, S.y + Math.round(S.h / 2)) };
  };

  it('inks the review stamp by verdict (design-system verdict inks)', async () => {
    const ink = (k) => hexRgb(VERDICT_STYLE[k].ink);
    expect(near((await verdictColorAt('pass')).stamp, ink('pass'), 3)).toBe(true);
    expect(near((await verdictColorAt({ verdict: 'fail', confidence: 95 })).stamp, ink('fail'), 3)).toBe(true);
    expect(near((await verdictColorAt({ verdict: 'uncertain' })).stamp, ink('uncertain'), 3)).toBe(true);
    expect(near((await verdictColorAt(undefined)).stamp, ink('uncertain'), 3)).toBe(true);
  });

  it('lays out both photos and draws marks rescaled from the analysed space', async () => {
    const before = await marked({ w: 1600, h: 1200, mx: 800, my: 600, ms: 80, mime: JimpMime.jpeg });
    const after = await marked({ w: 1600, h: 1200, mx: 0, my: 0, ms: 1, color: 0x0000ffff, mime: JimpMime.jpeg });
    const png = await sideBySide({
      before,
      after,
      // Box given in an 800x600 analysed space => (400..440, 300..340) => marker at 800..880 in source.
      beforeBoxes: [{ box: { x1: 400, y1: 300, x2: 440, y2: 340 }, color: 'red', label: 'Leak' }],
      beforeSize: { width: 800, height: 600 },
      verdict: { verdict: 'fail', confidence: 88, reasons: ['Defect still visible in the after photo', 'Second reason'] },
    });
    const img = await Jimp.fromBuffer(png);
    const L = cardLayout();
    expect([img.bitmap.width, img.bitmap.height]).toEqual([L.width, L.height]);
    // The 4:3 photo is fitted (contain) into the slot and centred.
    const s = L.slots[0];
    const k = Math.min(s.w / 1600, s.h / 1200);
    const ox = s.x + Math.floor((s.w - Math.round(1600 * k)) / 2);
    const oy = s.y + Math.floor((s.h - Math.round(1200 * k)) / 2);
    const at = (v) => Math.round(v * k);
    // Marker centre (840, 640) is untouched by the mark (regions are never filled).
    expect(near(rgba(img, ox + at(840), oy + at(640)), [255, 0, 0], 60)).toBe(true);
    // The top-left corner bracket of the reported-problem mark sits on the marker's corner in ghost
    // blue (probed down its arm, below the leader dot that marks the corner).
    expect(near(rgba(img, ox + at(800), oy + at(600) + 14), hexRgb(CARD_COLORS.markGhost), 40)).toBe(true);
    // Away from the marker (and the role tag in the top corner) the photo is unchanged.
    expect(near(rgba(img, ox + 40, oy + at(1200) - 40), [0x77, 0x77, 0x77], 12)).toBe(true);
  });

  it('rejects when a photo cannot be decoded', async () => {
    await expect(sideBySide({ before: Buffer.from('x'), after: Buffer.from('y'), verdict: 'pass' })).rejects.toThrow();
  });
});

describe('pixel font + encoding helpers', () => {
  it('measures and truncates text', () => {
    expect(measureText('ABC', 2)).toBe((3 * 6 - 1) * 2);
    expect(fitText('HELLO WORLD', measureText('HELLO', 1), 1)).toBe('HE...');
    expect(fitText('OK', 1000, 2)).toBe('OK');
  });
  it('draws glyph pixels in the given colour', () => {
    const bitmap = { width: 20, height: 10, data: Buffer.alloc(20 * 10 * 4) };
    drawText(bitmap, 'I', 0, 0, { scale: 1, color: 'red' });
    // 'I' top row = 01110 => x=1..3 lit at y=0, x=0 not lit.
    expect(bitmap.data[(0 * 20 + 2) * 4]).toBe(COLORS.red[0]);
    expect(bitmap.data[(0 * 20 + 0) * 4 + 3]).toBe(0);
  });
  it('toBase64 / toDataUrl', () => {
    expect(toBase64(Buffer.from('hi'))).toBe('aGk=');
    expect(toDataUrl(Buffer.from('hi'), 'image/png')).toBe('data:image/png;base64,aGk=');
  });
});
