import { useEffect, useRef, useState } from 'react';
import { GOOD_ALIGNMENT } from '../../lib/vision.js';
import { RegionMarks, useElementSize } from '../Photo.jsx';
import { EdgesIcon, ImageIcon } from '../Icons.jsx';

/** Max stage height; width is capped from it so the stage keeps the before photo's aspect exactly (scoring relies on it). */
const STAGE_MAX_H = 520;

/**
 * Registration target: a crosshair with an outer ring that shrinks toward it as alignment rises, and snaps
 * closed when the shot is lined up. This is the capture screen's one orchestrated motion.
 */
export function RegistrationTarget({ score, locked: lockedProp }) {
  const s = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
  const locked = lockedProp ?? s >= GOOD_ALIGNMENT;
  // Ring scale: 1 (wide open) at 0, approaching ~0.42 just below the threshold, 0.32 (closed on the cross) when locked.
  const scale = locked ? 0.32 : 1 - (Math.min(s, GOOD_ALIGNMENT) / GOOD_ALIGNMENT) * 0.58;
  return (
    <div className={`gl-target${locked ? ' is-locked' : ''}`} aria-hidden="true">
      <svg viewBox="-50 -50 100 100" width="100" height="100">
        <g className="gl-target-ring" style={{ transform: `scale(${scale})` }}>
          <circle r="44" className="gl-target-halo" />
          <circle r="44" className="gl-target-ink" />
        </g>
        <g className="gl-target-cross">
          <path d="M0 -26V26M-26 0H26" className="gl-target-halo" />
          <path d="M0 -26V26M-26 0H26" className="gl-target-ink" />
          <circle r="9" className="gl-target-halo" />
          <circle r="9" className="gl-target-ink" />
        </g>
      </svg>
    </div>
  );
}

/**
 * The capture stage: a base layer (live video or a photo) with the before photo laid over it as a
 * translucent ghost, or as its edges in non-photo blue that ink to white once lined up.
 *
 * Two layouts:
 * - default: the box has the before photo's aspect ratio and everything is `object-fit: cover`, so ghost
 *   and base line up exactly as they are scored (confirm step, file picker);
 * - `box` + `frame` (live camera): the stage is sized to the camera (edge to edge on a phone) and the ghost
 *   is letterboxed into `frame`, the stage pixels that are scored and snapped. Outside it the feed is dimmed.
 */
export function GhostStage({
  aspect,
  ghost,
  mode,
  opacity,
  defectBox,
  defectSpace,
  children,
  flash,
  score,
  locked: lockedProp,
  rail,
  overlay,
  showTarget = true,
  box = null,
  frame = null,
  maxHeight = STAGE_MAX_H,
}) {
  const [ref, size] = useElementSize();
  const locked = lockedProp ?? (Number.isFinite(score) && score >= GOOD_ALIGNMENT);
  const ghostOn = mode !== 'off' && ghost;
  const boxed = Boolean(box && frame);
  const fw = boxed ? frame.width : size.width;
  const fh = boxed ? frame.height : size.height;
  const stageStyle = box
    ? { width: `${box.width}px`, height: `${box.height}px` }
    : { aspectRatio: aspect || 4 / 3, maxWidth: `${Math.round(Math.max(160, maxHeight) * (aspect || 4 / 3))}px` };
  const frameStyle = boxed
    ? { left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.width}px`, height: `${frame.height}px` }
    : undefined;
  return (
    <div className="gl-stage-wrap">
      <div ref={ref} className={`gl-stage${locked ? ' is-locked' : ''}${box ? ' is-camera' : ''}`} style={stageStyle}>
        {children}
        <div className={`gl-stage-frame${boxed ? ' is-boxed' : ''}`} style={frameStyle}>
          {ghostOn && mode === 'photo' ? (
            <img className="gl-ghost" src={ghost.dataUrl} alt="" aria-hidden="true" style={{ opacity }} draggable={false} />
          ) : null}
          {ghostOn && mode === 'edges' && ghost.edgesUrl ? (
            <div
              className="gl-ghost gl-ghost-edges"
              aria-hidden="true"
              style={{
                opacity: Math.min(1, 0.25 + opacity * 1.2),
                WebkitMaskImage: `url(${ghost.edgesUrl})`,
                maskImage: `url(${ghost.edgesUrl})`,
              }}
            />
          ) : null}
          {ghostOn && defectBox && defectSpace && fw && fh ? (
            <RegionMarks width={fw} height={fh} space={defectSpace} marks={[{ box: defectBox, kind: 'reported' }]} />
          ) : null}
          {showTarget && ghostOn ? <RegistrationTarget score={score} locked={locked} /> : null}
        </div>
        {overlay}
        {flash ? <div className="gl-flash" key={flash} aria-hidden="true" /> : null}
        {rail ? <div className="gl-rail">{rail}</div> : null}
      </div>
    </div>
  );
}

/** "Lined up", "Almost. Hold steady.", or the directional hint from lib/vision. */
export function hintFor(score, hint, locked = null) {
  if (!Number.isFinite(score)) return 'Point the camera at the spot in the before photo';
  if (locked ?? score >= GOOD_ALIGNMENT) return 'Lined up. Hold steady and take the photo.';
  if (score >= GOOD_ALIGNMENT - 0.12) return `Almost. ${hint && hint !== 'Hold steady' ? `${hint.charAt(0).toUpperCase()}${hint.slice(1)}.` : 'Hold steady.'}`;
  return hint ? `${hint.charAt(0).toUpperCase()}${hint.slice(1)}.` : 'Keep moving to match the outline.';
}

/**
 * Alignment meter: a drafting ruler, not a progress bar. Ticks every 5, majors every 10, a triangular
 * index that moves with the score, and a shaded "lined up" zone from the threshold to 100.
 */
const ANNOUNCE = {
  far: 'Not lined up yet.',
  close: 'Almost lined up.',
  locked: 'Lined up. Hold steady and take the photo.',
};
const ANNOUNCE_MIN_MS = 2000;

export function AlignmentMeter({ score, hint, label = 'Alignment', live = true, locked: lockedProp, emptyText = 'Waiting for the camera' }) {
  const s = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : null;
  const locked = s != null && (lockedProp ?? s >= GOOD_ALIGNMENT);
  const pct = s == null ? null : Math.round(s * 100);
  // The live camera updates the score and hint every ~300 ms. Screen readers only hear the alignment
  // band (far / almost / lined up) when it changes, at most once every 2 s; the hint text is not live.
  const tone = s == null ? null : locked ? 'locked' : s >= GOOD_ALIGNMENT - 0.12 ? 'close' : 'far';
  const [announced, setAnnounced] = useState('');
  const last = useRef({ tone: null, at: 0 });
  useEffect(() => {
    if (!live || tone == null || tone === last.current.tone) return undefined;
    const wait = Math.max(0, last.current.at + ANNOUNCE_MIN_MS - Date.now());
    const id = setTimeout(() => {
      last.current = { tone, at: Date.now() };
      setAnnounced(ANNOUNCE[tone]);
    }, wait);
    return () => clearTimeout(id);
  }, [tone, live]);
  return (
    <div className={`gl-meter${locked ? ' is-locked' : ''}`}>
      <div className="gl-meter-head">
        <span className="gl-meter-label">{label}</span>
        <span className="gl-meter-value" data-gl-numeric>
          {pct == null ? emptyText : `${pct}%${locked ? ', lined up' : ''}`}
        </span>
      </div>
      <div
        className="gl-ruler"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? 0}
        aria-valuetext={pct == null ? 'No reading yet' : `${pct}%${locked ? ', lined up' : ''}`}
      >
        <div className="gl-ruler-zone" style={{ left: `${GOOD_ALIGNMENT * 100}%` }}>
          {/* Once the index is in the zone it would cover the label; the readout above already says "lined up". */}
          {s == null || s < GOOD_ALIGNMENT ? <span>Lined up</span> : null}
        </div>
        <div className="gl-ruler-ticks" />
        {pct != null ? <div className="gl-ruler-index" style={{ left: `${pct}%` }} /> : null}
      </div>
      <div className="gl-ruler-labels" aria-hidden="true" data-gl-numeric>
        <span>0</span>
        <span>50</span>
        <span>100</span>
      </div>
      {hint !== null ? (
        <p className="gl-meter-hint">{hint ?? hintFor(s, null)}</p>
      ) : null}
      {live ? (
        <span className="gl-visually-hidden" role="status" aria-live="polite">
          {announced}
        </span>
      ) : null}
    </div>
  );
}

const MODES = [
  { key: 'photo', label: 'Photo', icon: <ImageIcon size={20} /> },
  { key: 'edges', label: 'Edges', icon: <EdgesIcon size={20} /> },
];

/** Ghost opacity slider + Photo/Edges switch, for the control rail on the stage (44px targets). */
export function GhostControls({ mode, onMode, opacity, onOpacity, edgesReady = true }) {
  return (
    <div className="gl-ghost-controls">
      <label className="gl-range">
        <span>Ghost</span>
        <input
          type="range"
          min="0"
          max="0.8"
          step="0.05"
          value={Math.min(0.8, opacity)}
          onChange={(e) => onOpacity(Number(e.target.value))}
          aria-label="Ghost opacity"
        />
        <span className="gl-range-val" data-gl-numeric>
          {Math.round(Math.min(0.8, opacity) * 100)}%
        </span>
      </label>
      <div className="gl-segmented gl-segmented-rail" role="radiogroup" aria-label="Show the ghost as">
        {MODES.map((m) => (
          <label key={m.key} className={`gl-seg${mode === m.key ? ' is-on' : ''}${m.key === 'edges' && !edgesReady ? ' is-disabled' : ''}`}>
            <input
              type="radio"
              name="gl-ghost-mode"
              className="gl-visually-hidden"
              checked={mode === m.key}
              disabled={m.key === 'edges' && !edgesReady}
              onChange={() => onMode(m.key)}
            />
            {m.icon}
            <span>{m.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
