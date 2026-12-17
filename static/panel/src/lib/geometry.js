/** Pure geometry helpers shared by the capture stage and annotated images. */

/**
 * Source rectangle that reproduces CSS `object-fit: cover` of a srcW x srcH image into a box of `aspect`
 * (width / height). Used so the frame we score and snap is exactly what the technician saw under the ghost.
 * @returns {{sx:number, sy:number, sw:number, sh:number}}
 */
export function coverCrop(srcW, srcH, aspect) {
  if (!srcW || !srcH || !aspect) return { sx: 0, sy: 0, sw: srcW || 0, sh: srcH || 0 };
  const srcAspect = srcW / srcH;
  if (srcAspect > aspect) {
    const sw = Math.round(srcH * aspect);
    return { sx: Math.round((srcW - sw) / 2), sy: 0, sw, sh: srcH };
  }
  const sh = Math.round(srcW / aspect);
  return { sx: 0, sy: Math.round((srcH - sh) / 2), sw: srcW, sh };
}

/** Scale (w, h) down so the longest edge is at most `maxEdge`. Never upscales. */
export function fitWithin(w, h, maxEdge) {
  const s = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)), scale: s };
}

/**
 * Validate and clamp a BBox ({x1,y1,x2,y2}) to an image of size (w, h). Returns null for unusable boxes.
 * Accepts swapped corners.
 */
export function normalizeBox(box, w, h) {
  if (!box || !w || !h) return null;
  const vals = [box.x1, box.y1, box.x2, box.y2].map(Number);
  if (vals.some((v) => !Number.isFinite(v))) return null;
  let [x1, y1, x2, y2] = vals;
  if (x2 < x1) [x1, x2] = [x2, x1];
  if (y2 < y1) [y1, y2] = [y2, y1];
  x1 = Math.max(0, Math.min(w, x1));
  x2 = Math.max(0, Math.min(w, x2));
  y1 = Math.max(0, Math.min(h, y1));
  y2 = Math.max(0, Math.min(h, y2));
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  return { x1, y1, x2, y2 };
}

/**
 * Express a box (in the analysed image space `space`) as percentages, so it can be laid over an <img>
 * of any rendered size. Returns null if the box or space is unusable.
 */
export function boxToPercent(box, space) {
  const w = space?.width;
  const h = space?.height;
  const b = normalizeBox(box, w, h);
  if (!b) return null;
  return {
    left: (b.x1 / w) * 100,
    top: (b.y1 / h) * 100,
    width: ((b.x2 - b.x1) / w) * 100,
    height: ((b.y2 - b.y1) / h) * 100,
  };
}
