/**
 * Region boxes from an audit item's evidence (docs/INTERNAL_API.md AuditItemEvidence), mapped onto the photo as it
 * is drawn. Boxes are integer pixels {x1,y1,x2,y2} in that photo's analysedSize space, so they scale onto any
 * rendering of it (getImage returns a resized copy) by fraction.
 */

const clamp01 = (n) => Math.max(0, Math.min(1, n));
const num = (n) => (typeof n === 'number' ? n : Number(n));

/** A usable {x1,y1,x2,y2} box, or null. */
export function validBox(box) {
  if (!box || typeof box !== 'object') return null;
  const b = { x1: num(box.x1), y1: num(box.y1), x2: num(box.x2), y2: num(box.y2) };
  if (![b.x1, b.y1, b.x2, b.y2].every(Number.isFinite) || b.x2 <= b.x1 || b.y2 <= b.y1) return null;
  return b;
}

/** A usable {width,height}, or null. */
export function validSize(size) {
  const w = num(size?.width);
  const h = num(size?.height);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: w, height: h } : null;
}

/** The box as fractions (0..1) of its photo, or null. */
export function boxFraction(box, size) {
  const b = validBox(box);
  const s = validSize(size);
  if (!b || !s) return null;
  const f = { x1: clamp01(b.x1 / s.width), y1: clamp01(b.y1 / s.height), x2: clamp01(b.x2 / s.width), y2: clamp01(b.y2 / s.height) };
  return f.x2 - f.x1 > 0.005 && f.y2 - f.y1 > 0.005 ? f : null;
}

/** Evidence with its boxes checked, or null. Older rows (written before evidence was stored) have none. */
export function normalizeEvidence(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const before = ev.before || {};
  const after = ev.after || {};
  return {
    answers: ev.answers || {},
    unanswered: ev.unanswered && typeof ev.unanswered === 'object' ? ev.unanswered : null,
    defectLabel: typeof ev.defectLabel === 'string' && ev.defectLabel.trim() ? ev.defectLabel.trim() : null,
    before: { size: validSize(before.analysedSize), defectBox: validBox(before.defectBox) },
    after: {
      size: validSize(after.analysedSize),
      afterRegionBox: validBox(after.afterRegionBox),
      remainingDefectBox: validBox(after.remainingDefectBox),
    },
    verdictAt: ev.verdictAt || null,
  };
}

/** Sentence-case tag of at most 4 words for a mark ("Water leaking at the tap" -> "Water leaking at the"). */
export function shortTag(label, fallback) {
  if (!label) return fallback;
  const words = String(label).trim().split(/\s+/).slice(0, 4).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The one region a wall tile marks on its after photo: where the problem is still visible (fail), or the area in
 * question (needs review). null when the evidence has no after box (older rows, or a photo check stopped the run
 * before the visual check): the tile then frames the whole photo, which is what a reused photo deserves anyway.
 */
export function tileRegion(item) {
  const ev = item?.evidence;
  if (!ev?.after?.size) return null;
  const box = item.verdict === 'uncertain' ? ev.after.afterRegionBox || ev.after.remainingDefectBox : ev.after.remainingDefectBox || ev.after.afterRegionBox;
  const frac = boxFraction(box, ev.after.size);
  return frac ? { frac, ratio: ev.after.size.width / ev.after.size.height } : null;
}

/**
 * object-fit: cover framing that keeps `frac` (a region of the photo) in view: returns the CSS object-position
 * that centers the region as far as the crop allows, and the region's inset within the frame. `imgRatio` and
 * `frameRatio` are width / height. Returns null when the region would fall mostly outside the frame.
 */
export function coverFrame(frac, imgRatio, frameRatio) {
  if (!frac || !(imgRatio > 0) || !(frameRatio > 0)) return null;
  // Rendered photo size as a multiple of the frame (one axis is 1, the other overflows).
  const rw = imgRatio > frameRatio ? imgRatio / frameRatio : 1;
  const rh = imgRatio > frameRatio ? 1 : frameRatio / imgRatio;
  const fit = (lo, hi, scale) => {
    if (scale <= 1) return { offset: 0, pos: 50 };
    const center = ((lo + hi) / 2) * scale;
    const offset = Math.max(1 - scale, Math.min(0, 0.5 - center)); // offset of the photo's edge, in frame units
    return { offset, pos: (offset / (1 - scale)) * 100 };
  };
  const fx = fit(frac.x1, frac.x2, rw);
  const fy = fit(frac.y1, frac.y2, rh);
  const l = clamp01(fx.offset + frac.x1 * rw);
  const r = clamp01(fx.offset + frac.x2 * rw);
  const t = clamp01(fy.offset + frac.y1 * rh);
  const b = clamp01(fy.offset + frac.y2 * rh);
  if (r - l < 0.06 || b - t < 0.06) return null;
  // Keep the brackets off the very edge so their halo stays visible.
  const pad = 0.02;
  return {
    objectPosition: `${round(fx.pos)}% ${round(fy.pos)}%`,
    inset: { l: Math.max(pad, l), t: Math.max(pad, t), r: Math.max(pad, 1 - r), b: Math.max(pad, 1 - b) },
  };
}

const round = (n) => Math.round(n * 10) / 10;

/**
 * Marks for the evidence view (ImagePair `regions`): the reported problem in ghost brackets on the before photo,
 * and on the after photo the verdict's mark: redline brackets where it is still visible, a revision cloud for an
 * area in question, viridian brackets where it is fixed.
 */
export function detailRegions(item) {
  const ev = item?.evidence;
  if (!ev) return null;
  const before = ev.before.defectBox && ev.before.size ? [{ box: ev.before.defectBox, size: ev.before.size, kind: 'brackets', tone: 'ghost', tag: shortTag(ev.defectLabel, 'Reported problem') }] : [];
  const after = [];
  if (ev.after.size) {
    if (item.verdict === 'fail' && (ev.after.remainingDefectBox || ev.after.afterRegionBox)) {
      after.push({ box: ev.after.remainingDefectBox || ev.after.afterRegionBox, size: ev.after.size, kind: 'brackets', tone: 'fail', tag: 'Still visible' });
    } else if (item.verdict === 'uncertain' && (ev.after.afterRegionBox || ev.after.remainingDefectBox)) {
      after.push({ box: ev.after.afterRegionBox || ev.after.remainingDefectBox, size: ev.after.size, kind: 'cloud', tone: 'uncertain', tag: 'Fixed?' });
    } else if (item.verdict === 'pass' && ev.after.afterRegionBox) {
      after.push({ box: ev.after.afterRegionBox, size: ev.after.size, kind: 'brackets', tone: 'pass', tag: 'Fixed' });
    }
  }
  return before.length || after.length ? { before, after } : null;
}
