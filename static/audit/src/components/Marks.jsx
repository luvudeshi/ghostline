import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * Drafted marks over a photo (design system section 7). Drawn in screen pixels so bracket arms and cloud
 * scallops keep their size at any tile width. Every stroke is drawn twice: a 4px halo, then the 2px color.
 * The region is never filled and the rest of the photo is never dimmed: the evidence stays untouched.
 *
 * kind:  'brackets' (4 corner brackets) | 'cloud' (revision cloud, "this area is in question")
 * tone:  'fail' | 'pass' | 'uncertain' | 'ghost'
 * inset: region as fractions of the frame {t, r, b, l}. Callers pass the real region (item evidence boxes, see
 *        lib/regions.js) when they have one, else they frame the photo itself: "this photo", not "this exact spot".
 * draw:  play the draw-in (stroke-dashoffset): brackets extend from their corners, then the tag fades in. `index`
 *        staggers it by --gl-stagger. Durations come from tokens, so reduced motion makes it instant.
 */
export function Marks({ kind = 'brackets', tone = 'fail', inset = { t: 0.12, r: 0.12, b: 0.12, l: 0.12 }, dashed = false, draw = false, index = 0, scallop = 16, tag, tagGlyph }) {
  const ref = useRef(null);
  const [size, setSize] = useState(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize((s) => (s && Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  let paths = null;
  let region = null;
  if (size) {
    const x1 = Math.round(size.w * inset.l) + 0.5;
    const y1 = Math.round(size.h * inset.t) + 0.5;
    const x2 = Math.round(size.w * (1 - inset.r)) - 0.5;
    const y2 = Math.round(size.h * (1 - inset.b)) - 0.5;
    region = { x1, y1, x2, y2 };
    paths = kind === 'cloud' ? [cloudPath(x1, y1, x2, y2, scallop)] : bracketPaths(x1, y1, x2, y2);
  }

  const style = draw ? { '--mark-i': index } : undefined;
  const tagTop = region ? region.y2 + 10 : 0;
  const tagFits = size && region && tagTop + 22 <= size.h;
  // A region in the right part of the frame hangs its tag from its right corner, so the tag never runs off the photo.
  const tagRight = !!(size && region && region.x1 > size.w * 0.55);
  const leaderX = region ? (tagRight ? region.x2 - 6 : region.x1 + 6) : 0;
  const tagX = (inside) =>
    tagRight ? { right: size.w - region.x2 + (inside ? 6 : 0) } : { left: region ? region.x1 + (inside ? 6 : 0) : 8 };

  return (
    <span ref={ref} className={`marks marks--${tone} ${draw ? 'marks--draw' : ''}`} style={style} aria-hidden="true">
      {size && (
        <svg width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} className="marks__svg">
          {paths.map((d, i) => (
            <path key={`h${i}`} d={d} pathLength="1" className={`marks__halo ${dashed ? 'is-dashed' : ''}`} />
          ))}
          {paths.map((d, i) => (
            <path key={`c${i}`} d={d} pathLength={dashed ? undefined : '1'} className={`marks__ink ${dashed ? 'is-dashed' : ''}`} />
          ))}
          {tag && tagFits && (
            <>
              <path d={`M${leaderX} ${region.y2 + 1}V${tagTop}`} className="marks__leader-halo" />
              <path d={`M${leaderX} ${region.y2 + 1}V${tagTop}`} className="marks__leader" />
            </>
          )}
        </svg>
      )}
      {tag && size && (
        <span
          className="marks__tag"
          style={tagFits ? { ...tagX(false), top: tagTop } : { ...tagX(true), top: region ? region.y1 + 6 : 8 }}
        >
          {tagGlyph}
          {tag}
        </span>
      )}
    </span>
  );
}

function bracketPaths(x1, y1, x2, y2) {
  const short = Math.min(x2 - x1, y2 - y1);
  const arm = Math.max(10, Math.min(28, short * 0.18));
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

/** Revision cloud: walk each edge clockwise in semicircular scallops (about 7 to 10px radius) that bulge outward. */
function cloudPath(x1, y1, x2, y2, target = 16) {
  const edge = (len) => Math.max(2, Math.round(len / target));
  const w = x2 - x1;
  const h = y2 - y1;
  const nx = edge(w);
  const ny = edge(h);
  const sx = w / nx;
  const sy = h / ny;
  let d = `M${x1} ${y1}`;
  for (let i = 1; i <= nx; i += 1) d += `A${sx / 2} ${sx / 2} 0 0 1 ${x1 + sx * i} ${y1}`;
  for (let i = 1; i <= ny; i += 1) d += `A${sy / 2} ${sy / 2} 0 0 1 ${x2} ${y1 + sy * i}`;
  for (let i = 1; i <= nx; i += 1) d += `A${sx / 2} ${sx / 2} 0 0 1 ${x2 - sx * i} ${y2}`;
  for (let i = 1; i <= ny; i += 1) d += `A${sy / 2} ${sy / 2} 0 0 1 ${x1} ${y2 - sy * i}`;
  return `${d}Z`;
}
