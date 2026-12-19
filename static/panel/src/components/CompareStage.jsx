import { useEffect, useRef, useState } from 'react';
import { PhotoPlaceholder, RegionMarks, useElementSize } from './Photo.jsx';
import { GhostIcon, ImageIcon, WipeIcon } from './Icons.jsx';
import { commonView, cssTransform, describeTransform, isIdentity } from '../lib/register.js';
import { useRegistration } from '../lib/registerPhotos.js';
import './compare-align.css';

const MODES = [
  { key: 'after', label: 'After photo', icon: <ImageIcon /> },
  { key: 'wipe', label: 'Wipe', icon: <WipeIcon /> },
  { key: 'ghost', label: 'Ghost', icon: <GhostIcon /> },
];

/** object-fit: contain, as a rectangle, so marks can sit exactly on the rendered pixels. */
function containRect(W, H, w, h) {
  if (!W || !H || !w || !h) return null;
  const s = Math.min(W / w, H / h);
  const rw = w * s;
  const rh = h * s;
  return { left: (W - rw) / 2, top: (H - rh) / 2, width: rw, height: rh };
}

// The wipe sweep animates a registered custom property; without CSS.registerProperty it would jump, so it rests.
const CAN_SWEEP = typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function';

/** `bare`: the marks only, for drawing them above the ghost layer. */
function Layer({ shot, stage, marks, animate, alt, className = '', transform = null, bare = false }) {
  const rect = shot?.image ? containRect(stage.width, stage.height, shot.image.width, shot.image.height) : null;
  if (!rect) return null;
  const space = shot.space?.width ? shot.space : { width: shot.image.width, height: shot.image.height };
  return (
    <div className={`gl-compare-layer ${className}`} style={transform ? { ...rect, transform } : rect}>
      {bare ? null : <img src={shot.image.dataUrl} alt={alt} draggable={false} />}
      <RegionMarks width={rect.width} height={rect.height} space={space} marks={marks} animate={animate} />
    </div>
  );
}

/**
 * CSS transform (origin top-left) for a full-stage wrapper that zooms the stage onto `view` (fractions of the before
 * photo, from commonView), given where the before photo is drawn in the stage. Null when there is nothing to zoom.
 */
function stageView(view, beforeRect, stage) {
  if (!view || !beforeRect || !stage?.width || !stage?.height) return null;
  const x = beforeRect.left + view.x * beforeRect.width;
  const y = beforeRect.top + view.y * beforeRect.height;
  const w = view.w * beforeRect.width;
  const h = view.h * beforeRect.height;
  const z = Math.min(stage.width / w, stage.height / h);
  const dx = stage.width / 2 - z * (x + w / 2);
  const dy = stage.height / 2 - z * (y + h / 2);
  const f = (n, d = 2) => Number(n.toFixed(d));
  return `translate(${f(dx)}px, ${f(dy)}px) scale(${f(z, 4)})`;
}

/** Wraps stage layers in the shared crop of a lined-up pair; renders them untouched without one. */
function Framed({ transform, children }) {
  if (!transform) return children;
  return (
    <div className="gl-compare-view" style={{ transform }}>
      {children}
    </div>
  );
}

/**
 * The verdict hero: the after photo with the verdict drawn on it, plus two ways to hold it against the before
 * photo: a wipe (drag the line, or arrow keys) and the ghost (the before photo laid over at an adjustable
 * opacity, the same view the technician had while capturing).
 *
 * @param {{before:{image:object|null, space?:object}, after:{image:object|null, space?:object},
 *   beforeMarks:object[], afterMarks:object[], animate?:boolean, rule?:string, maxHeight?:number,
 *   stamp?:React.ReactNode, expectCompare?:boolean}} props
 *
 * `expectCompare`: both photos exist, so the Wipe/Ghost row is laid out from the first frame (disabled until
 * both have loaded) and the print below it does not move when they arrive. While the shown photo loads, the
 * stage holds a loading mat of the print's size (from the known `space`).
 *
 * The stage sits on a vellum sheet; under the print, the sheet's title strip holds `stamp` (the review stamp)
 * on the left and the caption on the right, so every mode (After photo, Wipe, Ghost) keeps one sheet.
 */
export function CompareStage({
  before,
  after,
  beforeMarks = [],
  afterMarks = [],
  animate = false,
  rule,
  maxHeight = 520,
  caption: baseCaption = null,
  stamp = null,
  expectCompare = false,
}) {
  const [mode, setMode] = useState('after');
  const [pos, setPos] = useState(50);
  const [ghost, setGhost] = useState(0.45);
  // Wipe and Ghost animate in only when the user picks them (#100): never on mount.
  const [entering, setEntering] = useState(null);
  useEffect(() => {
    if (!entering) return undefined;
    const t = setTimeout(() => setEntering(null), 1100);
    return () => clearTimeout(t);
  }, [entering]);
  const choose = (key) => {
    // The sweep waits for the registration slide when that is about to play; decided now, not while it runs.
    if (key === mode) setEntering(null);
    else if (key === 'ghost') setEntering('ghost');
    else if (key === 'wipe' && CAN_SWEEP) setEntering(fit && !slid ? 'wipe-late' : 'wipe');
    else setEntering(null);
    setMode(key);
  };
  const [ref, size] = useElementSize();
  const stageEl = useRef(null);
  const dragging = useRef(false);

  const main = after?.image ? after : before;
  const known = after?.space?.width && after?.space?.height ? after.space : before?.space?.width && before?.space?.height ? before.space : null;
  const aspect = main?.image ? main.image.width / main.image.height : known ? known.width / known.height : 4 / 3;
  const canCompare = Boolean(after?.image && before?.image);
  // The print is capped at maxHeight; the title strip under it takes the print's width so the stamp and the
  // caption line up with the print's edges.
  const printWidth = `${Math.round(maxHeight * aspect)}px`;

  // Automatic registration: the after photo is moved onto the before photo in Wipe and Ghost, so a technician
  // standing a step to the side does not spoil the comparison. Only applied when the match is confident.
  const reg = useRegistration(canCompare ? before.image.dataUrl : null, canCompare ? after.image.dataUrl : null);
  const fit = reg.result?.good && !isIdentity(reg.result.transform) ? reg.result.transform : null;
  const [lineUp, setLineUp] = useState(true);
  const comparing = canCompare && (mode === 'wipe' || mode === 'ghost');
  const aligned = Boolean(fit && lineUp && comparing);
  const afterRect = canCompare ? containRect(size.width, size.height, after.image.width, after.image.height) : null;
  const beforeRect = canCompare ? containRect(size.width, size.height, before.image.width, before.image.height) : null;
  const afterTransform = aligned && afterRect && beforeRect ? cssTransform(fit, afterRect, beforeRect) : null;
  // Registered framing (issue #32): Wipe and Ghost show the part of the before photo that the moved after photo also
  // covers, both photos zoomed by the same factor, so the spot sits at the same place and scale in each.
  const viewTransform = afterTransform ? stageView(commonView(fit, before.image.width / before.image.height, after.image.width / after.image.height), beforeRect, size) : null;
  // Not confident: the photos stay as taken, and the caption says why in plain words.
  const asTaken = canCompare && reg.status === 'done' && reg.result && !reg.result.good;
  // The after photo slides into place once (the one motion moment of this view); later changes are quick.
  const [slid, setSlid] = useState(false);
  useEffect(() => {
    if (!aligned || slid) return undefined;
    const t = setTimeout(() => setSlid(true), 600);
    return () => clearTimeout(t);
  }, [aligned, slid]);

  const setFromPointer = (e) => {
    const el = stageEl.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const p = ((e.clientX - r.left) / r.width) * 100;
    setPos(Math.max(0, Math.min(100, Math.round(p))));
  };

  const onKey = (e) => {
    setEntering(null);
    const step = e.shiftKey ? 10 : 2;
    let next = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = pos - step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = pos + step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 100;
    else if (e.key === 'PageDown') next = pos - 10;
    else if (e.key === 'PageUp') next = pos + 10;
    if (next == null) return;
    e.preventDefault();
    setPos(Math.max(0, Math.min(100, next)));
  };

  const lined = aligned
    ? ' The after photo is lined up with the before photo automatically.'
    : asTaken
      ? ' Photos taken from different spots, shown as taken.'
      : '';
  const caption =
    mode === 'wipe'
      ? `Before on the left, after on the right. Drag the line, or focus it and use the arrow keys.${lined}`
      : mode === 'ghost'
        ? `The before photo laid over the after photo, as the technician saw it while capturing.${lined}`
        : baseCaption;

  return (
    <div className="gl-compare">
      {canCompare || expectCompare ? (
        <div className="gl-compare-tools">
          <div className="gl-segmented" role="radiogroup" aria-label="How to show the photos">
            {MODES.map((m) => (
              <label key={m.key} className={`gl-seg${mode === m.key ? ' is-on' : ''}${m.key !== 'after' && !canCompare ? ' is-disabled' : ''}`}>
                <input
                  type="radio"
                  name="gl-compare-mode"
                  className="gl-visually-hidden"
                  checked={mode === m.key}
                  disabled={m.key !== 'after' && !canCompare}
                  onChange={() => choose(m.key)}
                />
                {m.icon}
                <span>{m.label}</span>
              </label>
            ))}
          </div>
          {fit && comparing ? (
            <label className="gl-lineup" title={describeTransform(fit)}>
              <input type="checkbox" checked={lineUp} onChange={(e) => setLineUp(e.target.checked)} />
              <span>Line up photos</span>
            </label>
          ) : null}
          {mode === 'ghost' ? (
            <label className="gl-range gl-range-inline">
              <span>Ghost</span>
              <input
                type="range"
                min="0"
                max="0.8"
                step="0.05"
                value={ghost}
                onChange={(e) => setGhost(Number(e.target.value))}
                aria-label="Ghost opacity"
              />
              <span className="gl-range-val" data-gl-numeric>
                {Math.round(ghost * 100)}%
              </span>
            </label>
          ) : null}
        </div>
      ) : null}

      <div className="gl-sheet gl-sheet-hero">
        <div className="gl-photo-mat">
          <div
            ref={(node) => {
              ref(node);
              stageEl.current = node;
            }}
            className={`gl-compare-stage gl-rule-${rule || 'none'}${mode === 'wipe' ? ' is-wipe' : ''}${
              entering === 'wipe' ? ' is-sweeping' : entering === 'wipe-late' ? ' is-sweeping after-slide' : ''
            }`}
            style={{ aspectRatio: aspect, maxWidth: printWidth, '--wipe-pos': pos }}
            onPointerDown={
              mode === 'wipe'
                ? (e) => {
                    setEntering(null);
                    dragging.current = true;
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    setFromPointer(e);
                  }
                : undefined
            }
            onPointerMove={mode === 'wipe' ? (e) => dragging.current && setFromPointer(e) : undefined}
            onPointerUp={() => {
              dragging.current = false;
            }}
            onPointerCancel={() => {
              dragging.current = false;
            }}
          >
            {main?.image ? null : <PhotoPlaceholder aspect={aspect} label="Loading photo" maxHeight={maxHeight} />}
            <Framed transform={viewTransform}>
              <Layer
                shot={main}
                stage={size}
                marks={mode === 'ghost' && canCompare ? [] : main === after ? afterMarks : beforeMarks}
                animate={animate}
                alt={main === after ? 'After photo' : 'Before photo'}
                className={fit ? `gl-registrable${slid ? '' : ' is-first'}` : ''}
                transform={main === after ? afterTransform : null}
              />
            </Framed>
            {canCompare && mode === 'wipe' ? (
              <div className="gl-compare-clip">
                <Framed transform={viewTransform}>
                  <Layer shot={before} stage={size} marks={beforeMarks} alt="Before photo" className="gl-compare-before" />
                </Framed>
              </div>
            ) : null}
            {canCompare && mode === 'ghost' ? (
              <>
                {/* The before photo as the blueline trace (the audit's recipe), under the verdict marks. */}
                <div className={`gl-compare-ghost${entering === 'ghost' ? ' is-entering' : ''}`} style={{ opacity: ghost }}>
                  <Framed transform={viewTransform}>
                    <Layer shot={before} stage={size} marks={[]} alt="" />
                  </Framed>
                </div>
                <div className="gl-compare-ghost-marks">
                  <Framed transform={viewTransform}>
                    <Layer shot={after} stage={size} marks={afterMarks} bare transform={afterTransform} />
                  </Framed>
                </div>
                <span className="gl-onphoto-tag gl-onphoto-before">Before, traced</span>
                <span className="gl-onphoto-tag gl-onphoto-after">After</span>
              </>
            ) : null}
            {canCompare && mode === 'wipe' ? (
              <>
                <span className="gl-onphoto-tag gl-onphoto-before" style={{ opacity: pos > 12 ? 1 : 0 }}>
                  Before
                </span>
                <span className="gl-onphoto-tag gl-onphoto-after" style={{ opacity: pos < 88 ? 1 : 0 }}>
                  After
                </span>
                <div
                  className="gl-wipe-handle"
                  role="slider"
                  tabIndex={0}
                  aria-label="Wipe between the before and after photos"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pos}
                  aria-valuetext={`${pos}% before photo`}
                  onKeyDown={onKey}
                >
                  <span className="gl-wipe-grip" aria-hidden="true">
                    <svg viewBox="0 0 16 16" width="16" height="16">
                      <circle cx="8" cy="8" r="3.25" />
                      <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" />
                    </svg>
                  </span>
                </div>
              </>
            ) : null}
          </div>
        </div>
        {stamp || caption ? (
          <div className="gl-title-strip" style={{ maxWidth: printWidth }}>
            {stamp}
            {caption ? <p className="gl-caption gl-print-caption">{caption}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
