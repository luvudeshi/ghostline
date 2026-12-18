import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useImage } from '../hooks/useImage.js';
import { normalizeBox } from '../lib/geometry.js';
import { Button } from './ui.jsx';
import { ImageIcon, SpinnerIcon } from './Icons.jsx';

/**
 * Photo frames and drafted region marks (design system section 7).
 * Marks are drawn in *screen* pixels (the SVG viewBox is the rendered size), so bracket arms, cloud scallops
 * and strokes keep their drafted proportions at any panel width. The evidence pixels are never filled,
 * tinted or dimmed.
 */

export function useElementSize() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef(null);
  const ref = useCallback((node) => {
    if (observer.current) observer.current.disconnect();
    observer.current = null;
    if (!node) return;
    const measure = () => {
      const r = node.getBoundingClientRect();
      setSize((s) => (Math.abs(s.width - r.width) < 0.5 && Math.abs(s.height - r.height) < 0.5 ? s : { width: r.width, height: r.height }));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(measure);
      observer.current.observe(node);
    }
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, size];
}

/** Loads either a Jira attachment (via the getImage resolver cache) or a local URL, and reports its size. */
export function usePhoto({ attachmentId, src, maxEdge = 1024 }) {
  const remote = useImage(src ? null : attachmentId, maxEdge);
  const [local, setLocal] = useState(null);
  useLayoutEffect(() => {
    if (!src) {
      setLocal(null);
      return undefined;
    }
    let alive = true;
    const img = new Image();
    img.onload = () => alive && setLocal({ dataUrl: src, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => alive && setLocal({ error: 'The photo could not be shown.' });
    img.src = src;
    return () => {
      alive = false;
    };
  }, [src]);
  if (src) {
    return {
      image: local?.dataUrl ? local : null,
      error: local?.error || null,
      loading: !local,
      retry: () => {},
    };
  }
  return remote;
}

const MARK_COLOR = {
  reported: 'var(--gl-mark-ghost)',
  pending: 'var(--gl-mark-ghost)',
  pass: 'var(--gl-mark-pass)',
  fail: 'var(--gl-mark-fail)',
  uncertain: 'var(--gl-mark-uncertain)',
};

/** Older callers pass tones; map them to mark kinds. */
const TONE_KIND = { danger: 'fail', success: 'pass', warning: 'uncertain', ghost: 'reported', info: 'pending' };

export function markKind(m) {
  return m.kind || TONE_KIND[m.tone] || (m.dashed ? 'pending' : 'reported');
}

/**
 * Marks v2 scale with the rendered photo (docs/design/BLUELINE_V2.md 2.2): heavier strokes and longer arms
 * on the hero, finer ones on thumbnails, so a bracket reads as drafted at every size.
 */
export function markScale(width) {
  if (width >= 480) return 'hero';
  if (width < 160) return 'thumb';
  return 'mid';
}

const ARM = {
  hero: { min: 14, k: 0.18, max: 32 },
  mid: { min: 10, k: 0.18, max: 28 },
  thumb: { min: 6, k: 0.22, max: 12 },
};

/** Scallop radius of the revision cloud per scale. */
const CLOUD_R = { hero: 9, mid: 7, thumb: 5 };

function bracketPaths({ x, y, w, h }, scale = 'mid') {
  const a = ARM[scale] || ARM.mid;
  const arm = Math.max(a.min, Math.min(a.max, a.k * Math.min(w, h)));
  const ax = Math.min(arm, w / 2);
  const ay = Math.min(arm, h / 2);
  const x2 = x + w;
  const y2 = y + h;
  // Each arm starts at its corner so the draw-in "extends from the corners".
  return [
    `M${x} ${y}H${x + ax}`,
    `M${x} ${y}V${y + ay}`,
    `M${x2} ${y}H${x2 - ax}`,
    `M${x2} ${y}V${y + ay}`,
    `M${x2} ${y2}H${x2 - ax}`,
    `M${x2} ${y2}V${y2 - ay}`,
    `M${x} ${y2}H${x + ax}`,
    `M${x} ${y2}V${y2 - ay}`,
  ];
}

/** Revision cloud: walk the box clockwise in arcs bulging outward (the drafting symbol for "in question"). */
function cloudPath({ x, y, w, h }, scale = 'mid') {
  const pitch = 2 * (CLOUD_R[scale] || CLOUD_R.mid);
  const seg = (len) => {
    const n = Math.max(2, Math.round(len / pitch));
    return { n, step: len / n };
  };
  const top = seg(w);
  const side = seg(h);
  // Alternate the arc radius by a pixel so the cloud reads as drawn by hand, not stamped from a template.
  const r = (s, i) => +(s * 0.52 + (i % 2 ? 1 : 0)).toFixed(2);
  let d = `M${x} ${y}`;
  for (let i = 1; i <= top.n; i += 1) d += `A${r(top.step, i)} ${r(top.step, i)} 0 0 1 ${x + top.step * i} ${y}`;
  for (let i = 1; i <= side.n; i += 1) d += `A${r(side.step, i)} ${r(side.step, i)} 0 0 1 ${x + w} ${y + side.step * i}`;
  for (let i = 1; i <= top.n; i += 1) d += `A${r(top.step, i)} ${r(top.step, i)} 0 0 1 ${x + w - top.step * i} ${y + h}`;
  for (let i = 1; i <= side.n; i += 1) d += `A${r(side.step, i)} ${r(side.step, i)} 0 0 1 ${x} ${y + h - side.step * i}`;
  return `${d}Z`;
}

const TAG_H = 20;

function placeTag(box, text, W, H) {
  const tw = Math.min(W - 12, Math.round(text.length * 6.6 + 14));
  const gap = 14;
  const m = 6;
  const cy = Math.max(m, Math.min(H - TAG_H - m, box.y + box.h / 2 - TAG_H / 2));
  const cx = Math.max(m, Math.min(W - tw - m, box.x + box.w / 2 - tw / 2));
  const candidates = [
    { x: box.x + box.w + gap, y: Math.max(m, box.y - TAG_H / 2), corner: [box.x + box.w, box.y], edge: 'left' },
    { x: box.x - gap - tw, y: Math.max(m, box.y - TAG_H / 2), corner: [box.x, box.y], edge: 'right' },
    { x: cx, y: box.y - gap - TAG_H, corner: [box.x + box.w / 2 < cx ? box.x : box.x + box.w, box.y], edge: 'bottom' },
    { x: cx, y: box.y + box.h + gap, corner: [box.x + box.w / 2 < cx ? box.x : box.x + box.w, box.y + box.h], edge: 'top' },
    { x: box.x + box.w + gap, y: cy, corner: [box.x + box.w, box.y + box.h], edge: 'left' },
  ];
  for (const c of candidates) {
    if (c.x >= m && c.x + tw <= W - m && c.y >= m && c.y + TAG_H <= H - m) {
      const ax = c.edge === 'left' ? c.x : c.edge === 'right' ? c.x + tw : Math.max(c.x + 8, Math.min(c.x + tw - 8, c.corner[0]));
      const ay = c.edge === 'bottom' ? c.y + TAG_H : c.edge === 'top' ? c.y : c.y + TAG_H / 2;
      return { x: c.x, y: c.y, w: tw, leader: { x1: c.corner[0], y1: c.corner[1], x2: ax, y2: ay } };
    }
  }
  return { x: Math.min(box.x + 6, W - tw - m), y: Math.min(box.y + 6, H - TAG_H - m), w: tw, leader: null };
}

/**
 * SVG + tag overlay for one rendered photo.
 * @param {{width:number,height:number, space:{width:number,height:number}, marks:object[], animate?:boolean}} props
 */
export function RegionMarks({ width, height, space, marks = [], animate = false }) {
  if (!width || !height || !space?.width || !space?.height) return null;
  const sx = width / space.width;
  const sy = height / space.height;
  const scale = markScale(width);
  const drawn = marks
    .map((m, i) => {
      const n = normalizeBox(m.box, space.width, space.height);
      if (!n) return null;
      const px = { x: n.x1 * sx, y: n.y1 * sy, w: (n.x2 - n.x1) * sx, h: (n.y2 - n.y1) * sy };
      const kind = markKind(m);
      // Thumbnails carry the brackets only: a tag would cover the evidence it points at.
      const text = m.label && scale !== 'thumb' ? `${m.n ? `${m.n}  ` : ''}${m.label}` : null;
      return { ...m, i, kind, px, tag: text ? { text, ...placeTag(px, text, width, height) } : null };
    })
    .filter(Boolean);
  if (!drawn.length) return null;
  const drawCls = animate ? ' gl-mark-draw' : '';
  return (
    <div className={`gl-marks gl-marks-${scale}${animate ? ' is-animated' : ''}`} aria-hidden="true">
      <svg className="gl-marks-svg" viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
        {drawn.map((m) => {
          const color = MARK_COLOR[m.kind];
          const dashed = m.kind === 'pending';
          const shapes = m.kind === 'uncertain' ? [cloudPath(m.px, scale)] : bracketPaths(m.px, scale);
          return (
            <g key={m.i} className={`gl-mark gl-mark-${m.kind}`}>
              {m.tag?.leader ? (
                <g className={animate ? 'gl-mark-tagline' : undefined}>
                  <line {...m.tag.leader} className="gl-leader-halo" />
                  <line {...m.tag.leader} className="gl-leader-ink" style={{ stroke: color }} />
                  <circle cx={m.tag.leader.x1} cy={m.tag.leader.y1} r="3" className="gl-leader-dot" style={{ fill: color }} />
                </g>
              ) : null}
              {shapes.map((d, k) => (
                <path
                  key={`h${k}`}
                  d={d}
                  className={`gl-mark-halo${dashed ? '' : drawCls}`}
                  pathLength={dashed ? undefined : 1}
                />
              ))}
              {shapes.map((d, k) => (
                <path
                  key={`c${k}`}
                  d={d}
                  className={`gl-mark-ink${dashed ? ' gl-mark-march' : drawCls}`}
                  pathLength={dashed ? undefined : 1}
                  style={{ stroke: color }}
                />
              ))}
            </g>
          );
        })}
      </svg>
      {drawn.map((m) =>
        m.tag ? (
          <span
            key={`t${m.i}`}
            className={`gl-mark-tag gl-mark-tag-${m.kind}${animate ? ' gl-mark-tag-in' : ''}`}
            style={{ left: m.tag.x, top: m.tag.y, maxWidth: m.tag.w }}
          >
            {m.tag.text}
          </span>
        ) : null,
      )}
    </div>
  );
}

/** Missing / failed / loading states share the vellum mat so the layout never jumps. */
export function PhotoPlaceholder({ aspect = 4 / 3, error, onRetry, label, still = false }) {
  return (
    <div className="gl-photo-empty" style={{ aspectRatio: aspect }} role={error ? 'alert' : 'status'}>
      {error || still || !label ? <ImageIcon size={16} /> : <SpinnerIcon size={16} />}
      <span>{error || label || 'No photo'}</span>
      {error && onRetry ? (
        <Button appearance="link" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A photo print on the vellum mat, with a role rule along its top edge (blueline for the before photo,
 * verdict color for the after photo) and drafted marks on top.
 *
 * @param {{attachmentId?:string, src?:string, space?:{width:number,height:number}|null, marks?:object[],
 *   role?:'before'|'after', rule?:'pass'|'fail'|'uncertain'|'pending'|null, caption?:React.ReactNode,
 *   alt?:string, maxHeight?:number, maxEdge?:number, animate?:boolean, children?:React.ReactNode}} props
 */
export function Photo({
  attachmentId,
  src,
  space,
  marks = [],
  role = 'after',
  rule = null,
  caption,
  alt,
  maxHeight = 460,
  maxEdge = 1024,
  animate = false,
  className = '',
  emptyLabel = 'No photo',
  children,
}) {
  const { image, error, loading, retry } = usePhoto({ attachmentId, src, maxEdge });
  const [frameRef, size] = useElementSize();
  const sp = space?.width && space?.height ? space : image ? { width: image.width, height: image.height } : null;
  const aspect = image ? image.width / image.height : sp ? sp.width / sp.height : 4 / 3;
  const ruleCls = role === 'before' ? 'gl-rule-before' : `gl-rule-${rule || 'none'}`;

  return (
    <figure className={`gl-photo ${className}`} style={image ? { maxWidth: `${Math.round(maxHeight * aspect)}px` } : undefined}>
      <div className="gl-photo-mat">
        {!attachmentId && !src ? (
          <PhotoPlaceholder aspect={aspect} label={emptyLabel} still />
        ) : error ? (
          <PhotoPlaceholder aspect={aspect} error={error} onRetry={retry} />
        ) : loading || !image ? (
          <PhotoPlaceholder aspect={aspect} label="Loading photo" />
        ) : (
          <div
            ref={frameRef}
            className={`gl-photo-frame ${ruleCls}`}
            style={{ aspectRatio: aspect, maxWidth: `${Math.round(maxHeight * aspect)}px` }}
          >
            <img src={image.dataUrl} alt={alt || (role === 'before' ? 'Before photo' : 'After photo')} draggable={false} />
            {sp ? <RegionMarks width={size.width} height={size.height} space={sp} marks={marks} animate={animate} /> : null}
            {children}
          </div>
        )}
      </div>
      {caption ? <figcaption className="gl-caption">{caption}</figcaption> : null}
    </figure>
  );
}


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
  const x = Math.max(0, Math.min(img.width - w, cx - w / 2));
  const y = Math.max(0, Math.min(img.height - h, cy - h / 2));
  return { x, y, w, h, box: { x1: n.x1 * kx - x, y1: n.y1 * ky - y, x2: n.x2 * kx - x, y2: n.y2 * ky - y } };
}

/** One close-up tile: the image scaled so `crop` fills the tile; marks redrawn in crop space. */
export function CloseUp({ image, crop, role, rule, mark, alt }) {
  const [ref, size] = useElementSize();
  if (!image || !crop) return <PhotoPlaceholder aspect={crop ? crop.w / crop.h : 4 / 3} label={image ? null : 'Loading photo'} />;
  const ruleCls = role === 'before' ? 'gl-rule-before' : `gl-rule-${rule || 'none'}`;
  const style = {
    width: `${(image.width / crop.w) * 100}%`,
    left: `${(-crop.x / crop.w) * 100}%`,
    top: `${(-crop.y / crop.h) * 100}%`,
  };
  return (
    <div ref={ref} className={`gl-closeup-frame ${ruleCls}`} style={{ aspectRatio: crop.w / crop.h }}>
      <img src={image.dataUrl} alt={alt} draggable={false} style={style} />
      {role === 'before' || role === 'after' ? (
        <span className={`gl-onphoto-tag gl-onphoto-${role}`} aria-hidden="true">
          {role === 'before' ? 'Before' : 'After'}
        </span>
      ) : null}
      {mark ? (
        <RegionMarks
          width={size.width}
          height={size.height}
          space={{ width: crop.w, height: crop.h }}
          marks={[{ ...mark, box: crop.box, label: null }]}
        />
      ) : null}
    </div>
  );
}
