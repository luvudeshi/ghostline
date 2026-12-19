import React, { useCallback, useEffect, useRef, useState } from 'react';
import { loadImage } from '../lib/api.js';
import { GhostModeIcon, PairIcon, RegistrationIcon, VerdictGlyph, WipeIcon } from './Icons.jsx';
import { Marks } from './Marks.jsx';
import { commonView, cssTransformContained, cssView, describeTransform, isIdentity } from '../lib/register.js';
import { useRegistration } from '../lib/registerPhotos.js';
import './compare-align.css';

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
export function BluelinePrint({ src, opacity, className = '', fit = 'contain', position, onAnimationEnd }) {
  return (
    <span className={`blueline ${className}`} style={opacity == null ? undefined : { opacity }} aria-hidden="true" onAnimationEnd={onAnimationEnd}>
      <img src={src} alt="" style={position ? { objectFit: fit, objectPosition: position } : { objectFit: fit }} draggable="false" />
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

/** The shared compare control order (Blueline v2 3.5): After photo, Side by side, Wipe, Ghost. The audit has no
 * after-only view, so it shows the last three. Wipe stays the default. */
const MODES = [
  { id: 'side', label: 'Side by side', Icon: PairIcon },
  { id: 'wipe', label: 'Wipe', Icon: WipeIcon },
  { id: 'ghost', label: 'Ghost', Icon: GhostModeIcon },
];

/**
 * Before/after compare with three views:
 *  - Wipe: both photos in one frame, the after photo clipped at a draggable cut line (the review queue's signature).
 *  - Side by side: two prints, before with a blueline top rule, after with a rule in its verdict color.
 *  - Ghost: the before photo as a blueline tracing over the after photo, with a Ghost opacity slider (0 to 80%).
 * Photos are shown whole (object-fit: contain), except when they are lined up: then all three views show the same
 * shared crop of both photos (registered framing, issue #32), so switching views never moves the spot. The stage
 * and its controls sit on the lightbox plate.
 */
/** Natural aspect ratio of a loaded data URL, or null. */
function useImageRatio(src) {
  const [r, setR] = useState(null);
  useEffect(() => {
    if (!src) {
      setR(null);
      return undefined;
    }
    let alive = true;
    const im = new Image();
    im.onload = () => alive && im.naturalWidth && im.naturalHeight && setR(im.naturalWidth / im.naturalHeight);
    im.src = src;
    return () => {
      alive = false;
    };
  }, [src]);
  return r;
}

const clamp01 = (n) => Math.max(0, Math.min(1, n));

// The wipe sweep animates the registered --wipe; without CSS.registerProperty it would jump, so it rests (#100).
const CAN_SWEEP = typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function';

/**
 * A box in the analysed image's pixel space ({x1,y1,x2,y2} over size {width,height}) as an inset of the stage,
 * accounting for the letterbox that object-fit: contain adds when the photo and the stage differ in shape.
 */
function regionInset(box, size, imgRatio, stageRatio) {
  if (!box || !size?.width || !size?.height) return null;
  const { x1, y1, x2, y2 } = box;
  if (![x1, y1, x2, y2].every((n) => Number.isFinite(Number(n))) || x2 <= x1 || y2 <= y1) return null;
  const r = imgRatio || size.width / size.height;
  let rw = 1;
  let rh = 1;
  if (r > stageRatio) rh = stageRatio / r;
  else rw = r / stageRatio;
  const ox = (1 - rw) / 2;
  const oy = (1 - rh) / 2;
  return {
    l: ox + clamp01(x1 / size.width) * rw,
    t: oy + clamp01(y1 / size.height) * rh,
    r: 1 - (ox + clamp01(x2 / size.width) * rw),
    b: 1 - (oy + clamp01(y2 / size.height) * rh),
  };
}

/** Region marks for one photo, laid over the stage. `regions` is [{box, size, kind, tone, tag}]. */
function RegionLayer({ regions, imgRatio, stageRatio, side, tagMaxX = 1 }) {
  const marks = (regions || [])
    .map((m) => ({ ...m, inset: regionInset(m.box, m.size, imgRatio, stageRatio) }))
    .filter((m) => m.inset);
  if (!marks.length) return null;
  return (
    <span className={`compare__layer compare__layer--${side}`} aria-hidden="true">
      {marks.map((m, i) => (
        <Marks key={i} kind={m.kind || 'brackets'} tone={m.tone || 'ghost'} inset={m.inset} tag={m.tag} dashed={m.dashed} tagMaxX={tagMaxX} />
      ))}
    </span>
  );
}

export function ImagePair({ beforeId, afterId, maxEdge = 1024, compact = false, verdict = null, stageRef = null, regions = null }) {
  const before = useAttachmentImage(beforeId, maxEdge);
  const after = useAttachmentImage(afterId, maxEdge);
  const both = !!(before.data && after.data);
  const [mode, setMode] = useState('wipe');
  const [ghost, setGhost] = useState(45);
  // Wipe and Ghost animate in only when the user picks them (#100): never on mount or a new review-queue item.
  const [entering, setEntering] = useState(null);
  // The entry animation clears itself; a child's animationend bubbling up (a mark drawing) must not.
  const endEntry = (e) => {
    if (e.target === e.currentTarget) setEntering(null);
  };
  const effective = both ? mode : 'side';
  const beforeRatio = useImageRatio(before.data?.dataUrl);
  const afterRatio = useImageRatio(after.data?.dataUrl);
  // The stage takes the before photo's shape, so the ghost and the after photo share one frame.
  const ratio = beforeRatio || afterRatio || 4 / 3;
  const beforeMarks = <RegionLayer regions={regions?.before} imgRatio={beforeRatio} stageRatio={ratio} side="before" />;
  const afterMarks = <RegionLayer regions={regions?.after} imgRatio={afterRatio} stageRatio={ratio} side="after" />;
  // In the Wipe the before layer is cut at the line: its tags stop at the default cut (not the live position, so they
  // don't jump while the line is dragged).
  const beforeMarksWipe = <RegionLayer regions={regions?.before} imgRatio={beforeRatio} stageRatio={ratio} side="before" tagMaxX={0.5} />;

  const afterTone = verdict && verdict !== 'skipped' ? verdict : 'none';

  // Automatic registration: the after photo is moved onto the before photo, so a technician who stood a step to the
  // side or closer does not spoil the comparison. Only applied when the match is confident. All three views then
  // show the same framing: the part of the before photo that the moved after photo also covers (commonView), so the
  // same physical area sits at the same place and scale in Wipe, Ghost and both prints of Side by side.
  const reg = useRegistration(both ? before.data.dataUrl : null, both ? after.data.dataUrl : null);
  const fit = reg.result?.good && !isIdentity(reg.result.transform) ? reg.result.transform : null;
  // Not confident: the photos stay as taken, and one plain line says why.
  const asTaken = both && reg.status === 'done' && reg.result && !reg.result.good;
  const [lineUp, setLineUp] = useState(true);
  const comparing = both;
  const aligned = Boolean(fit && lineUp && comparing && beforeRatio && afterRatio);
  const view = aligned ? commonView(fit, beforeRatio, afterRatio) : null;
  const [slid, setSlid] = useState(false);
  useEffect(() => {
    if (!aligned || slid) return undefined;
    const t = setTimeout(() => setSlid(true), 600);
    return () => clearTimeout(t);
  }, [aligned, slid]);
  const registration = fit
    ? { transform: aligned ? cssTransformContained(fit, ratio, afterRatio, beforeRatio) : 'none', first: !slid }
    : null;

  return (
    <div className={`compare ${compact ? 'compare--compact' : ''}`}>
      {effective === 'wipe' && (
        <Wipe
          before={before.data}
          after={after.data}
          ratio={ratio}
          afterTone={afterTone}
          stageRef={stageRef}
          beforeMarks={beforeMarksWipe}
          afterMarks={afterMarks}
          registration={registration}
          view={view}
          entering={entering === 'wipe' ? entering : null}
          onTouch={() => setEntering(null)}
          onEntered={endEntry}
        />
      )}

      {effective === 'ghost' && (
        <div className="compare__stage" style={{ aspectRatio: ratio }} ref={stageRef} tabIndex={-1}>
          <Framed view={view}>
            <Registered registration={registration}>
              <img src={after.data.dataUrl} alt="After photo with the before photo traced over it" className="compare__img" draggable="false" />
            </Registered>
            <BluelinePrint src={before.data.dataUrl} opacity={ghost / 100} className={`compare__ghost${entering === 'ghost' ? ' is-entering' : ''}`} onAnimationEnd={endEntry} />
            {beforeMarks}
            <Registered registration={registration} marks>
              {afterMarks}
            </Registered>
          </Framed>
          <span className="compare__tag compare__tag--left">Before, traced</span>
          <span className="compare__tag compare__tag--right">After</span>
        </div>
      )}

      {effective === 'side' && (
        <div className="compare__pair">
          <figure className="print print--before">
            <div className="print__mat" style={{ aspectRatio: ratio }}>
              {before.data ? (
                <Framed view={view}>
                  <img src={before.data.dataUrl} alt="Before photo" draggable="false" />
                  {beforeMarks}
                </Framed>
              ) : (
                <PhotoState img={before} missing="No before photo" label="before photo" />
              )}
            </div>
            <figcaption>Before</figcaption>
          </figure>
          <figure className={`print print--after print--${afterTone}`}>
            <div className="print__mat" style={{ aspectRatio: ratio }}>
              {after.data ? (
                <Framed view={view}>
                  <Registered registration={registration}>
                    <img src={after.data.dataUrl} alt={registration ? 'After photo, lined up with the before photo' : 'After photo'} draggable="false" />
                  </Registered>
                  <Registered registration={registration} marks>
                    {afterMarks}
                  </Registered>
                </Framed>
              ) : (
                <PhotoState img={after} missing="No after photo" label="after photo" />
              )}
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
              onClick={() => {
                if (id !== effective && id === 'ghost') setEntering('ghost');
                else if (id !== effective && id === 'wipe' && CAN_SWEEP) setEntering('wipe');
                else setEntering(null);
                setMode(id);
              }}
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
        {fit && comparing && (
          <label className="lineup" title={describeTransform(fit)}>
            <input type="checkbox" checked={lineUp} onChange={(e) => setLineUp(e.target.checked)} />
            <span>Line up photos</span>
          </label>
        )}
        {effective === 'wipe' && <span className="compare__hint">Drag the line, or use the arrow keys.</span>}
      </div>
      {asTaken && <p className="compare__note">Photos taken from different spots, shown as taken.</p>}
    </div>
  );
}

/**
 * Moves its children (the after photo, or its marks) onto the before photo when registration is on. Without a
 * registration it renders the children untouched. `marks` lifts the wrapper to the marks layer.
 */
function Registered({ registration, marks = false, children }) {
  if (!registration) return children;
  return (
    <span
      className={`compare__reg${marks ? ' compare__reg--marks' : ''}${registration.first ? ' is-first' : ''}`}
      style={{ transform: registration.transform }}
    >
      {children}
    </span>
  );
}

/**
 * Shows its children through the shared crop of a lined-up pair (`view` from commonView): both photos are zoomed by
 * the same factor around the same spot, so nothing is stretched. Without a view it renders the children untouched.
 */
function Framed({ view, children }) {
  if (!view) return children;
  return (
    <span className="compare__view" style={{ transform: cssView(view) }}>
      {children}
    </span>
  );
}

/** One frame, both photos, the after photo clipped at the cut line. role=slider on the grip. */
function Wipe({ before, after, ratio, afterTone, stageRef, beforeMarks = null, afterMarks = null, registration = null, view = null, entering = null, onTouch = () => {}, onEntered = () => {} }) {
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
    onTouch();
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setFromX(e.clientX);
  };
  const onPointerMove = (e) => dragging.current && setFromX(e.clientX);
  const onPointerUp = () => {
    dragging.current = false;
  };

  const onKeyDown = (e) => {
    onTouch();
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
      className={`compare__stage compare__stage--wipe compare__stage--${afterTone}${
        entering === 'wipe' ? ' is-sweeping' : ''
      }`}
      onAnimationEnd={onEntered}
      style={{ aspectRatio: ratio, '--wipe': `${pos}%` }}
      ref={setRefs}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <Framed view={view}>
        <img src={before.dataUrl} alt="Before photo" className="compare__img" draggable="false" />
      </Framed>
      {registration ? (
        <>
          {/* The clip stays on the stage's cut line; the photo moves inside it. */}
          <span className="compare__after-clip">
            <Framed view={view}>
              <Registered registration={registration}>
                <img src={after.dataUrl} alt="After photo" className="compare__img" draggable="false" />
              </Registered>
            </Framed>
          </span>
          {view ? (
            <span className="compare__before-clip">
              <Framed view={view}>{beforeMarks}</Framed>
            </span>
          ) : (
            beforeMarks
          )}
          <span className="compare__after-clip compare__after-clip--marks">
            <Framed view={view}>
              <Registered registration={registration} marks>
                {afterMarks}
              </Registered>
            </Framed>
          </span>
        </>
      ) : (
        <>
          <img src={after.dataUrl} alt="After photo" className="compare__img compare__img--after" draggable="false" />
          {beforeMarks}
          {afterMarks}
        </>
      )}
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
