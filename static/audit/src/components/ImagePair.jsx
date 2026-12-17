import React, { useCallback, useEffect, useRef, useState } from 'react';
import { loadImage } from '../lib/api.js';
import { GhostModeIcon, PairIcon, RegistrationIcon, VerdictGlyph, WipeIcon } from './Icons.jsx';

/** Loads one Jira attachment through the getImage resolver (data URL). */
export function useAttachmentImage(attachmentId, maxEdge = 1024) {
  const [state, setState] = useState({ loading: !!attachmentId, data: null, error: null });
  useEffect(() => {
    if (!attachmentId) {
      setState({ loading: false, data: null, error: null });
      return undefined;
    }
    let alive = true;
    setState({ loading: true, data: null, error: null });
    loadImage(attachmentId, maxEdge).then(
      (data) => alive && setState({ loading: false, data, error: null }),
      (error) => alive && setState({ loading: false, data: null, error }),
    );
    return () => {
      alive = false;
    };
  }, [attachmentId, maxEdge]);
  return state;
}

/**
 * The before photo as a blueline print: grayscale, multiplied with non-photo blue, so it reads as a tracing
 * of the scene rather than a second photograph. Used for the ghost in compare views and on wall tiles.
 */
export function BluelinePrint({ src, opacity, className = '', fit = 'contain' }) {
  return (
    <span className={`blueline ${className}`} style={opacity == null ? undefined : { opacity }} aria-hidden="true">
      <img src={src} alt="" style={{ objectFit: fit }} draggable="false" />
    </span>
  );
}

function PhotoState({ img, missing, label }) {
  if (img.loading) {
    return (
      <span className="photo-state" role="status" aria-label={`Loading ${label}`}>
        <VerdictGlyph verdict="pending" size={20} />
      </span>
    );
  }
  return <span className="photo-state photo-state--missing">{img.error ? `The ${label} could not be loaded.` : missing}</span>;
}

const MODES = [
  { id: 'wipe', label: 'Wipe', Icon: WipeIcon },
  { id: 'side', label: 'Side by side', Icon: PairIcon },
  { id: 'ghost', label: 'Ghost', Icon: GhostModeIcon },
];

/**
 * Before/after compare with three views:
 *  - Wipe: both photos in one frame, the after photo clipped at a draggable cut line (the review queue's signature).
 *  - Side by side: two prints, before with a blueline top rule, after with a rule in its verdict color.
 *  - Ghost: the before photo as a blueline tracing over the after photo, with a Ghost opacity slider (0 to 80%).
 * Photos are never cropped (object-fit: contain on the vellum mat).
 */
export function ImagePair({ beforeId, afterId, maxEdge = 1024, compact = false, verdict = null, stageRef = null }) {
  const before = useAttachmentImage(beforeId, maxEdge);
  const after = useAttachmentImage(afterId, maxEdge);
  const both = !!(before.data && after.data);
  const [mode, setMode] = useState('wipe');
  const [ghost, setGhost] = useState(45);
  const [ratio, setRatio] = useState(4 / 3);
  const effective = both ? mode : 'side';

  useEffect(() => {
    const src = before.data?.dataUrl || after.data?.dataUrl;
    if (!src) return undefined;
    let alive = true;
    const im = new Image();
    im.onload = () => alive && im.naturalWidth && im.naturalHeight && setRatio(im.naturalWidth / im.naturalHeight);
    im.src = src;
    return () => {
      alive = false;
    };
  }, [before.data, after.data]);

  const afterTone = verdict && verdict !== 'skipped' ? verdict : 'none';

  return (
    <div className={`compare ${compact ? 'compare--compact' : ''}`}>
      {effective === 'wipe' && <Wipe before={before.data} after={after.data} ratio={ratio} afterTone={afterTone} stageRef={stageRef} />}

      {effective === 'ghost' && (
        <div className="compare__stage" style={{ aspectRatio: ratio }} ref={stageRef} tabIndex={-1}>
          <img src={after.data.dataUrl} alt="After photo with the before photo traced over it" className="compare__img" draggable="false" />
          <BluelinePrint src={before.data.dataUrl} opacity={ghost / 100} className="compare__ghost" />
          <span className="compare__tag compare__tag--left">Before, traced</span>
          <span className="compare__tag compare__tag--right">After</span>
        </div>
      )}

      {effective === 'side' && (
        <div className="compare__pair">
          <figure className="print print--before">
            <div className="print__mat" style={{ aspectRatio: ratio }}>
              {before.data ? <img src={before.data.dataUrl} alt="Before photo" draggable="false" /> : <PhotoState img={before} missing="No before photo" label="before photo" />}
            </div>
            <figcaption>Before</figcaption>
          </figure>
          <figure className={`print print--after print--${afterTone}`}>
            <div className="print__mat" style={{ aspectRatio: ratio }}>
              {after.data ? <img src={after.data.dataUrl} alt="After photo" draggable="false" /> : <PhotoState img={after} missing="No after photo" label="after photo" />}
            </div>
            <figcaption>After</figcaption>
          </figure>
        </div>
      )}

      <div className="compare__bar">
        <div className="segmented" role="group" aria-label="How to compare the photos">
          {MODES.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="segmented__btn"
              aria-pressed={effective === id}
              disabled={!both && id !== 'side'}
              onClick={() => setMode(id)}
              title={!both && id !== 'side' ? 'Needs both photos' : undefined}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
        {effective === 'ghost' && (
          <label className="ghost-slider">
            <span>Ghost</span>
            <input type="range" min="0" max="80" step="1" value={ghost} onChange={(e) => setGhost(Number(e.target.value))} aria-valuetext={`${ghost}%`} />
            <span className="ghost-slider__val" data-gl-numeric>
              {ghost}%
            </span>
          </label>
        )}
        {effective === 'wipe' && <span className="compare__hint">Drag the line, or use the arrow keys.</span>}
      </div>
    </div>
  );
}

/** One frame, both photos, the after photo clipped at the cut line. role=slider on the grip. */
function Wipe({ before, after, ratio, afterTone, stageRef }) {
  const [pos, setPos] = useState(50);
  const frame = useRef(null);
  const dragging = useRef(false);

  const setFromX = useCallback((clientX) => {
    const r = frame.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    setPos(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)));
  }, []);

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setFromX(e.clientX);
  };
  const onPointerMove = (e) => dragging.current && setFromX(e.clientX);
  const onPointerUp = () => {
    dragging.current = false;
  };

  const onKeyDown = (e) => {
    const step = e.shiftKey ? 10 : 2;
    let next = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = pos - step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = pos + step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 100;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    setPos(Math.max(0, Math.min(100, next)));
  };

  const setRefs = (el) => {
    frame.current = el;
    if (stageRef) stageRef.current = el;
  };

  return (
    <div
      className={`compare__stage compare__stage--wipe compare__stage--${afterTone}`}
      style={{ aspectRatio: ratio, '--wipe': `${pos}%` }}
      ref={setRefs}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <img src={before.dataUrl} alt="Before photo" className="compare__img" draggable="false" />
      <img src={after.dataUrl} alt="After photo" className="compare__img compare__img--after" draggable="false" />
      <span className="compare__tag compare__tag--left">Before</span>
      <span className="compare__tag compare__tag--right">After</span>
      <span className="wipe__line" aria-hidden="true" />
      <span
        className="wipe__grip"
        role="slider"
        tabIndex={0}
        aria-label="Cut line between the before and after photo"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pos)}
        aria-valuetext={`${Math.round(pos)}% before, ${100 - Math.round(pos)}% after`}
        onKeyDown={onKeyDown}
      >
        <RegistrationIcon size={18} />
      </span>
    </div>
  );
}

/** Small thumbnail on the vellum mat, used in chains, clusters and list rows. */
export function Thumb({ attachmentId, alt, maxEdge = 360, className = '', children }) {
  const img = useAttachmentImage(attachmentId, maxEdge);
  return (
    <span className={`thumb ${className}`}>
      {img.data ? (
        <img src={img.data.dataUrl} alt={alt} draggable="false" />
      ) : img.loading ? (
        <span className="thumb__state" role="status" aria-label="Loading photo">
          <VerdictGlyph verdict="pending" />
        </span>
      ) : (
        <span className="thumb__state thumb__state--none">No photo</span>
      )}
      {children}
    </span>
  );
}
