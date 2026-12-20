/**
 * Close-up geometry (pure, unit-tested from the repo root): where a crop sits in its photo, how a stored crop
 * fills a tile of the pair's shape, and when a tile's role tag would sit on its mark.
 */
import { normalizeBox } from './geometry.js';

/** Crop rectangle (image pixels) around a box in `space`, padded, optionally forced to an aspect. */
export function cropRect(box, space, img, { pad = 0.35, aspect = null } = {}) {
  if (!img?.width || !space?.width) return null;
  const n = normalizeBox(box, space.width, space.height);
  if (!n) return null;
  const kx = img.width / space.width;
  const ky = img.height / space.height;
  let w = (n.x2 - n.x1) * kx;
  let h = (n.y2 - n.y1) * ky;
  const cx = ((n.x1 + n.x2) / 2) * kx;
  const cy = ((n.y1 + n.y2) / 2) * ky;
  w *= 1 + pad * 2;
  h *= 1 + pad * 2;
  if (aspect) {
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
  }
  w = Math.min(w, img.width);
  h = Math.min(h, img.height);
  let x = Math.max(0, Math.min(img.width - w, cx - w / 2));
  let y = Math.max(0, Math.min(img.height - h, cy - h / 2));
  // A crop that had to be cut to the photo's edge would lose the forced shape: grow the other side again and
  // letterbox it (the bands show the mat), so the tiles of a pair stay the same height.
  if (aspect && w > 0 && h > 0 && Math.abs(w / h - aspect) > 0.001) {
    if (w / h < aspect) {
      const nw = h * aspect;
      x -= (nw - w) / 2;
      w = nw;
    } else {
      const nh = w / aspect;
      y -= (nh - h) / 2;
      h = nh;
    }
  }
  return { x, y, w, h, box: { x1: n.x1 * kx - x, y1: n.y1 * ky - y, x2: n.x2 * kx - x, y2: n.y2 * ky - y } };
}

/** Height of the role tag's band at the top of a tile: the role rule, the tag's inset, the tag and a margin. */
const ROLE_TAG_BAND = 34;
/** Horizontal room each role tag takes from its side of the tile, inset and margin included. */
const ROLE_TAG_SPAN = { before: 70, after: 62 };

/**
 * Would the role tag sit on the mark's corner brackets? True when the mark's top edge is inside the tag's band
 * and its corner on the tag's side is under the tag. Then the tag is left out: the role rule along the top
 * edge and the left/right order (said in the caption) still tell the tiles apart.
 */
export function roleTagHitsMark(role, box, crop, size) {
  if (!box || !crop?.w || !crop?.h || !size?.width || !size?.height) return false;
  const kx = size.width / crop.w;
  const ky = size.height / crop.h;
  const top = Math.min(box.y1, box.y2) * ky;
  if (top >= ROLE_TAG_BAND) return false;
  if (role === 'before') return Math.min(box.x1, box.x2) * kx < ROLE_TAG_SPAN.before;
  return Math.max(box.x1, box.x2) * kx > size.width - ROLE_TAG_SPAN.after;
}

/**
 * A stored crop filling a tile of `aspect` (width / height): the crop is trimmed to the tile's shape, so both
 * tiles of a pair are full-bleed at the same height. `frac` is an optional box in fractions (0..1) of the crop:
 * the trim is centred on it and never cuts it. Only a mark too big for the trimmed window widens the window,
 * and then just enough to keep it whole (x or y may then be negative: bands on the other axis).
 * Null for a missing image (or one without a size) or a box without four finite coordinates (a malformed box
 * from the server): the caller then shows the whole crop, unmarked (`wholeCrop`).
 */
export function fitCrop(img, frac, aspect) {
  if (!img) return null;
  if (frac != null && !['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(frac[k]))) return null;
  const W = img.width;
  const H = img.height;
  if (!(W > 0 && H > 0 && Number.isFinite(W) && Number.isFinite(H))) return null;
  const scale = (x, y) => (frac ? { x1: frac.x1 * W - x, y1: frac.y1 * H - y, x2: frac.x2 * W - x, y2: frac.y2 * H - y } : null);
  if (!(aspect > 0)) return { x: 0, y: 0, w: W, h: H, box: scale(0, 0) };
  // Trim the width of a crop wider than the tile, the height of one taller than it.
  const wide = W / H > aspect;
  const full = wide ? W : H;
  const other = wide ? H : W;
  let span = wide ? other * aspect : other / aspect;
  let centre = full / 2;
  if (frac) {
    const a = Math.max(0, Math.min(wide ? frac.x1 : frac.y1, wide ? frac.x2 : frac.y2)) * full;
    const b = Math.min(1, Math.max(wide ? frac.x1 : frac.y1, wide ? frac.x2 : frac.y2)) * full;
    centre = (a + b) / 2;
    // The mark's brackets with a little room either side.
    span = Math.min(full, Math.max(span, (b - a) * 1.1));
  }
  const start = Math.max(0, Math.min(full - span, centre - span / 2));
  const otherSpan = wide ? span / aspect : span * aspect;
  const otherStart = (other - otherSpan) / 2;
  const x = wide ? start : otherStart;
  const y = wide ? otherStart : start;
  const w = wide ? span : otherSpan;
  const h = wide ? otherSpan : span;
  return { x, y, w, h, box: scale(x, y) };
}

/** The whole image as a crop with no mark: the fallback when `fitCrop` can't place one. Null without a size. */
export function wholeCrop(img) {
  const W = img?.width;
  const H = img?.height;
  return W > 0 && H > 0 && Number.isFinite(W) && Number.isFinite(H) ? { x: 0, y: 0, w: W, h: H, box: null } : null;
}
