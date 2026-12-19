import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * Drafted marks over a photo (design system section 7). Drawn in screen pixels so bracket arms and cloud
 * scallops keep their size at any tile width. Every stroke is drawn twice: a halo, then the color. Stroke weight,
 * bracket arm and scallop follow the rendered width (Blueline v2 2.2): hero >= 480px, thumb < 160px, tile between.
 * The region is never filled and the rest of the photo is never dimmed: the evidence stays untouched.
 *
 * kind:  'brackets' (4 corner brackets) | 'cloud' (revision cloud, "this area is in question")
 * tone:  'fail' | 'pass' | 'uncertain' | 'ghost'
 * inset: region as fractions of the frame {t, r, b, l}. Callers pass the real region (item evidence boxes, see
 *        lib/regions.js) when they have one, else they frame the photo itself: "this photo", not "this exact spot".
 * draw:  play the draw-in (stroke-dashoffset): brackets extend from their corners, then the tag fades in. `index`
 *        staggers it by --gl-stagger. Durations come from tokens, so reduced motion makes it instant.
 * tagMaxX: where the tag must stop, as a fraction of the width (default 1). The Wipe's before layer passes the cut
 *        line (0.5), so a tag that would cross it hangs left from the region's right corner instead of being sliced.
 *        Inside a compare stage the fraction is of the stage, not of the marks: a zoomed view (commonView) scales and
 *        shifts the marks, so the visible window and the cut line are measured in the marks' own pixels.
 */
export function Marks({ kind = 'brackets', tone = 'fail', inset = { t: 0.12, r: 0.12, b: 0.12, l: 0.12 }, dashed = false, draw = false, index = 0, scallop, tag, tagGlyph, tagMaxX = 1 }) {
  const ref = useRef(null);
  const [size, setSize] = useState(null);
  const tagRef = useRef(null);
  const tagTextRef = useRef(null);
  const [tagW, setTagW] = useState(0);
  const [view, setView] = useState(null); // {l, r}: visible window over a compare stage, r at tagMaxX

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    // Layout size, not getBoundingClientRect: the drawing is in the element's own pixels, and a zoomed or registered
    // view transforms both it and the photo under it. The transformed size put the region off by the zoom factor.
    const measure = () => {
      const cs = getComputedStyle(el); // unrounded, unlike offsetWidth
      const r = { width: parseFloat(cs.width) || el.offsetWidth, height: parseFloat(cs.height) || el.offsetHeight };
      if (r.width && r.height) setSize((s) => (s && Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Blueline v2 2.2: the stroke, bracket arm and cloud scallop follow the rendered photo width.
  const scale = !size ? 'tile' : size.w >= 480 ? 'hero' : size.w < 160 ? 'thumb' : 'tile';
  let paths = null;
  let region = null;
  if (size) {
    const x1 = Math.round(size.w * inset.l) + 0.5;
    const y1 = Math.round(size.h * inset.t) + 0.5;
    const x2 = Math.round(size.w * (1 - inset.r)) - 0.5;
    const y2 = Math.round(size.h * (1 - inset.b)) - 0.5;
    region = { x1, y1, x2, y2 };
    paths = kind === 'cloud' ? [cloudPath(x1, y1, x2, y2, scallop || SCALLOP[scale])] : bracketPaths(x1, y1, x2, y2, scale);
  }

  const style = draw ? { '--mark-i': index } : undefined;
  // Tags never sit in the bottom 12% of a photo, where cameras burn in their timestamp. Below the region if it
  // fits above that band, else above the region, else just inside its top edge. Table and chain thumbnails
  // (under 120px) carry no tags; a wall tile on a phone keeps its tag even at thumbnail stroke weight.
  const showTag = !!(tag && size && region && size.w >= 120);
  const floor = size ? size.h * 0.88 : 0;
  let place = 'inside';
  if (showTag && region.y2 + TAG_GAP + TAG_H <= floor) place = 'below';
  else if (showTag && region.y1 - TAG_GAP - TAG_H >= 4) place = 'above';
  const tagTop = !region ? 8 : place === 'below' ? region.y2 + TAG_GAP : place === 'above' ? region.y1 - TAG_GAP - TAG_H : region.y1 + 6;
  // A region in the right part of the frame hangs its tag from its right corner, so the tag never runs off the photo.
  // tagMaxX (the wipe line) is a second right edge: a tag that would cross it hangs left from the region's right
  // corner when that fits, or, when the region itself runs past the line, ends at the line. Otherwise it is capped
  // so the text ellipsizes instead of being sliced by the clip.
  const limit = !size ? 0 : view ? view.r : tagMaxX * size.w;
  const minX = view ? view.l : 0; // the visible left edge (a zoomed view crops the marks' left part)
  let anchorRight = null; // x of the tag's right edge; null: the tag starts at the region's left corner
  if (region && size) {
    const crosses = region.x2 > limit;
    const tooLong = !!(showTag && tagW && region.x1 + tagW > limit);
    if (!crosses && (region.x1 > size.w * 0.45 || (tooLong && region.x2 - tagW >= minX))) anchorRight = region.x2;
    else if (crosses && tooLong && region.x1 < limit - 4) anchorRight = limit - 4;
  }
  const atCorner = region && anchorRight === region.x2;
  const leaderX = region ? (atCorner ? region.x2 - 6 : region.x1 + 6) : 0;
  const leaderFrom = place === 'below' ? region?.y2 : region?.y1;
  const leaderTo = place === 'below' ? tagTop : tagTop + TAG_H;
  const leader = showTag && place !== 'inside' ? `M${leaderX} ${leaderFrom}V${leaderTo}` : null;
  const tagX = (inside) =>
    anchorRight !== null ? { right: size.w - anchorRight + (inside && atCorner ? 6 : 0) } : { left: region ? region.x1 + (inside ? 6 : 0) : 8 };
  const tagMaxW = showTag ? Math.max(40, anchorRight !== null ? anchorRight - minX - 4 : Math.min(size.w, limit) - region.x1 - 4) : 0;

  // The tag's natural width (text not ellipsized), measured after layout so the flip above can use it.
  useLayoutEffect(() => {
    const el = tagRef.current;
    const text = tagTextRef.current;
    if (!el || !text) return;
    const w = Math.ceil(el.offsetWidth - text.clientWidth + text.scrollWidth);
    setTagW((cur) => (Math.abs(cur - w) < 1 ? cur : w));
  });

  // Over a compare stage: the part of the marks the stage shows, and where tagMaxX falls, in the marks' own pixels.
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = showTag && el ? el.closest('.compare__stage') : null;
    let next = null;
    const w = stage ? parseFloat(getComputedStyle(el).width) || el.offsetWidth : 0;
    if (stage && w) {
      const m = el.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      const k = m.width / w || 1;
      next = { l: Math.max(0, (s.left - m.left) / k), r: Math.min(w, (s.left + s.width * tagMaxX - m.left) / k) };
    }
    setView((cur) => (cur === next || (cur && next && Math.abs(cur.l - next.l) < 1 && Math.abs(cur.r - next.r) < 1) ? cur : next));
  });

  return (
    <span ref={ref} className={`marks marks--${tone} marks--${scale} ${draw ? 'marks--draw' : ''}`} style={style} aria-hidden="true">
      {size && (
        <svg width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} className="marks__svg">
          {paths.map((d, i) => (
            <path key={`h${i}`} d={d} pathLength="1" className={`marks__halo ${dashed ? 'is-dashed' : ''}`} />
          ))}
          {paths.map((d, i) => (
            <path key={`c${i}`} d={d} pathLength={dashed ? undefined : '1'} className={`marks__ink ${dashed ? 'is-dashed' : ''}`} />
          ))}
          {leader && (
            <>
              <path d={leader} pathLength="1" className="marks__leader-halo" />
              <path d={leader} pathLength="1" className="marks__leader" />
              {/* The leader dot: where the callout attaches to the region, as on a drawing. */}
              <circle cx={leaderX} cy={leaderFrom} r={LEADER_DOT} className="marks__dot" />
            </>
          )}
        </svg>
      )}
      {showTag && (
        <span ref={tagRef} className="marks__tag" style={{ ...tagX(place === 'inside'), top: tagTop, maxWidth: tagMaxW }}>
          {tagGlyph}
          <span ref={tagTextRef} className="marks__tag-text">
            {tag}
          </span>
        </span>
      )}
    </span>
  );
}

const TAG_H = 20;
const TAG_GAP = 8;
const LEADER_DOT = 3;
const SCALLOP = { thumb: 10, tile: 14, hero: 18 };
const ARM = {
  thumb: { min: 6, share: 0.22, max: 12 },
  tile: { min: 10, share: 0.18, max: 28 },
  hero: { min: 14, share: 0.18, max: 32 },
};

function bracketPaths(x1, y1, x2, y2, scale = 'tile') {
  const short = Math.min(x2 - x1, y2 - y1);
  const a = ARM[scale] || ARM.tile;
  const arm = Math.max(a.min, Math.min(a.max, short * a.share));
  // Each arm starts at its corner, so the draw-in extends the brackets outward from the corners.
  return [
    `M${x1} ${y1}V${y1 + arm}`,
    `M${x1} ${y1}H${x1 + arm}`,
    `M${x2} ${y1}H${x2 - arm}`,
    `M${x2} ${y1}V${y1 + arm}`,
    `M${x2} ${y2}V${y2 - arm}`,
    `M${x2} ${y2}H${x2 - arm}`,
    `M${x1} ${y2}H${x1 + arm}`,
    `M${x1} ${y2}V${y2 - arm}`,
  ];
}

/**
 * Revision cloud: walk each edge clockwise in scallops that bulge outward (5, 7 or 9px radius by scale). Every
 * other arc is 1px flatter, so the cloud reads as drawn by hand rather than stamped from a template.
 */
function cloudPath(x1, y1, x2, y2, target = 16) {
  const edge = (len) => Math.max(2, Math.round(len / target));
  const w = x2 - x1;
  const h = y2 - y1;
  const nx = edge(w);
  const ny = edge(h);
  const sx = w / nx;
  const sy = h / ny;
  const r = (s, i) => (i % 2 ? s / 2 + 1 : s / 2).toFixed(2);
  let d = `M${x1} ${y1}`;
  for (let i = 1; i <= nx; i += 1) d += `A${r(sx, i)} ${r(sx, i)} 0 0 1 ${x1 + sx * i} ${y1}`;
  for (let i = 1; i <= ny; i += 1) d += `A${r(sy, i)} ${r(sy, i)} 0 0 1 ${x2} ${y1 + sy * i}`;
  for (let i = 1; i <= nx; i += 1) d += `A${r(sx, i)} ${r(sx, i)} 0 0 1 ${x2 - sx * i} ${y2}`;
  for (let i = 1; i <= ny; i += 1) d += `A${r(sy, i)} ${r(sy, i)} 0 0 1 ${x1} ${y2 - sy * i}`;
  return `${d}Z`;
}
