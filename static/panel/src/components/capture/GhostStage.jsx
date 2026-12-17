import { boxToPercent } from '../../lib/geometry.js';
import { GOOD_ALIGNMENT, POOR_ALIGNMENT } from '../../lib/vision.js';
import { GhostIcon } from '../Icons.jsx';

/** Max stage height; width is capped from it so the stage keeps the BEFORE aspect exactly (scoring relies on it). */
const STAGE_MAX_H = 520;

/**
 * The capture "stage": a base layer (live video or a photo) with the BEFORE photo overlaid as a translucent
 * ghost, or as glowing edges. Everything is `object-fit: cover` in a box with the BEFORE aspect ratio, so the
 * ghost and the base line up exactly as they will be scored and snapped.
 */
export function GhostStage({ aspect, ghost, mode, opacity, defectBox, defectSpace, children, footer, flash }) {
  const pct = defectBox && defectSpace ? boxToPercent(defectBox, defectSpace) : null;
  const ghostOn = mode !== 'off' && ghost;
  return (
    <div
      className="gl-stage"
      style={{ aspectRatio: aspect || 4 / 3, maxWidth: `${Math.round(STAGE_MAX_H * (aspect || 4 / 3))}px` }}
    >
      {children}
      {ghostOn && mode === 'photo' ? (
        <img className="gl-ghost" src={ghost.dataUrl} alt="" aria-hidden="true" style={{ opacity }} draggable={false} />
      ) : null}
      {ghostOn && mode === 'edges' && ghost.edgesUrl ? (
        <img
          className="gl-ghost gl-ghost-edges"
          src={ghost.edgesUrl}
          alt=""
          aria-hidden="true"
          style={{ opacity: Math.min(1, opacity * 1.7) }}
          draggable={false}
        />
      ) : null}
      {ghostOn && pct ? (
        <div
          className="gl-stage-box"
          style={{ left: `${pct.left}%`, top: `${pct.top}%`, width: `${pct.width}%`, height: `${pct.height}%` }}
        />
      ) : null}
      <div className="gl-reticle" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
      {flash ? <div className="gl-flash" key={flash} aria-hidden="true" /> : null}
      {footer ? <div className="gl-stage-footer">{footer}</div> : null}
    </div>
  );
}

/** Live alignment meter (score in 0..1). Green at GOOD_ALIGNMENT and above. */
export function AlignmentMeter({ score, hint, compact = false }) {
  const s = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : null;
  const tone = s == null ? 'neutral' : s >= GOOD_ALIGNMENT ? 'success' : s >= POOR_ALIGNMENT ? 'warning' : 'danger';
  return (
    <div className={`gl-meter gl-meter-${tone}${compact ? ' gl-meter-compact' : ''}`} aria-live="polite">
      <div className="gl-meter-row">
        <span className="gl-meter-label">
          <GhostIcon size={14} /> Alignment
        </span>
        <span className="gl-meter-value">{s == null ? '…' : `${Math.round(s * 100)}%`}</span>
      </div>
      <div className="gl-meter-track">
        <div className="gl-meter-fill" style={{ width: `${(s ?? 0) * 100}%` }} />
        <div className="gl-meter-tick" style={{ left: `${GOOD_ALIGNMENT * 100}%` }} title="Good alignment" />
      </div>
      {hint ? <div className="gl-meter-hint">{hint}</div> : null}
    </div>
  );
}

const MODES = [
  { key: 'photo', label: 'Ghost' },
  { key: 'edges', label: 'Edges' },
  { key: 'off', label: 'Off' },
];

/** Ghost opacity slider + overlay mode switch. */
export function GhostControls({ mode, onMode, opacity, onOpacity, edgesReady = true }) {
  return (
    <div className="gl-ghost-controls">
      <div className="gl-segmented" role="radiogroup" aria-label="Ghost overlay">
        {MODES.map((m) => (
          <button
            key={m.key}
            type="button"
            role="radio"
            aria-checked={mode === m.key}
            className={mode === m.key ? 'is-on' : ''}
            disabled={m.key === 'edges' && !edgesReady}
            onClick={() => onMode(m.key)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <label className="gl-slider">
        <span>Opacity</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={opacity}
          disabled={mode === 'off'}
          onChange={(e) => onOpacity(Number(e.target.value))}
          aria-label="Ghost opacity"
        />
        <span className="gl-slider-val">{Math.round(opacity * 100)}%</span>
      </label>
    </div>
  );
}
