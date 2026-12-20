import { CrossIcon, InfoIcon, SpinnerIcon, VerdictGlyph, WarningIcon } from './Icons.jsx';
import { useState } from 'react';
import { formatWhen } from './format.js';
import { handoffScope, wasShown } from '../lib/handoff.js';
import './handoff.css';

/** Status tone (lib/status.js) to the design system's verdict state. */
export const TONE_STATE = {
  success: 'pass',
  danger: 'fail',
  warning: 'uncertain',
  info: 'pending',
  neutral: 'idle',
};

export function toneState(tone) {
  return TONE_STATE[tone] || 'idle';
}

/** A print's caption: the role word in 12/600, then when, comma-joined ("After, 16 Dec 18:29"). */
export function printCaption(role, iso, verb = '') {
  const when = formatWhen(iso);
  return (
    <>
      <span className="gl-caption-role">{role}</span>
      {when ? `, ${verb ? `${verb} ` : ''}${when}` : ''}
    </>
  );
}

/**
 * A photo's caption from its capture time, or, when the photo carries none, from when it was attached
 * ("After, attached 16 Dec 18:29"), so the caption never dates a photo the photo checks say can't be dated.
 */
export function photoCaption(role, capturedAt, attachedAt) {
  return capturedAt ? printCaption(role, capturedAt) : printCaption(role, attachedAt, 'attached');
}

/** Certainty in words first (microcopy rule 5); the number only in details. */
export function certaintyWord(value) {
  const v = Number(value);
  if (value == null || !Number.isFinite(v)) return null;
  if (v >= 85) return 'Sure';
  if (v >= 60) return 'Fairly sure';
  return 'Unsure';
}

/**
 * The shared status lozenge (Blueline v2, 3.3): tinted body, state ink, 1px inset border, 12px glyph.
 * `bold` is kept for callers but no longer fills the lozenge: bold fills are for chart bars only.
 * `glyph` swaps the glyph only (say 'waiting' for a state that waits on a person), never the colour.
 */
export function Lozenge({ tone = 'neutral', children, bold = false, glyph = null }) {
  const state = toneState(tone);
  return (
    <span className={`gl-lozenge gl-state-${state}${bold ? ' gl-lozenge-bold' : ''}`}>
      <VerdictGlyph state={glyph || state} size={12} />
      <span>{children}</span>
    </span>
  );
}

export function Chip({ tone = 'neutral', icon, children, title }) {
  return (
    <span className={`gl-chip gl-state-${toneState(tone)}`} title={title}>
      {icon}
      <span>{children}</span>
    </span>
  );
}

/**
 * Buttons. `primary` is the graphite ink fill (never blue: blue means "before photo" here), `default` is a
 * Jira-like neutral, `subtle` and `link` are text buttons. `success` is kept as an alias of primary.
 */
export function Button({ appearance = 'default', loading = false, icon, children, className = '', disabled = false, ...rest }) {
  const app = appearance === 'success' ? 'primary' : appearance;
  // `disabled` is taken out of `rest` so a caller's disabled={false} can never re-enable a loading button.
  return (
    <button type="button" className={`gl-btn gl-btn-${app} ${className}`} aria-busy={loading || undefined} {...rest} disabled={loading || disabled}>
      {loading ? <SpinnerIcon size={16} /> : icon}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

const BANNER_ICON = {
  danger: <VerdictGlyph state="fail" />,
  warning: <WarningIcon />,
  success: <VerdictGlyph state="pass" />,
  info: <InfoIcon />,
};

/** Inline section message (Jira-like). Never blocks the rest of the panel. */
export function Banner({ tone = 'info', title, children, action, onDismiss }) {
  return (
    <div className={`gl-banner gl-banner-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="gl-banner-icon">{BANNER_ICON[tone] || BANNER_ICON.info}</span>
      <div className="gl-banner-body">
        {title ? <strong>{title}</strong> : null}
        {children ? <div>{children}</div> : null}
        {action ? <div className="gl-banner-action">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button type="button" className="gl-icon-btn" aria-label="Dismiss" onClick={onDismiss}>
          <CrossIcon size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** Loading placeholder: the empty vellum mat with a tracing circle. No shimmer. */
export function Skeleton({ aspect = 4 / 3, label }) {
  return (
    <div className="gl-skeleton" style={{ aspectRatio: aspect }} role="status">
      <SpinnerIcon size={16} />
      {label ? <span>{label}</span> : null}
    </div>
  );
}

/** Certainty as words plus a short drafted ruler (0 to 100). */
export function ConfidenceBar({ value, tone = 'neutral' }) {
  const v = Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : null;
  const word = certaintyWord(v);
  return (
    <span className={`gl-certainty gl-state-${toneState(tone)}`}>
      <span className="gl-certainty-word">{word || 'Certainty unknown'}</span>
      {v == null ? null : (
        <span className="gl-certainty-num" data-gl-numeric>
          ({Math.round(v)}%)
        </span>
      )}
    </span>
  );
}

/** A ruled checklist row: glyph column, label, answer. The punch list is rows, not cards. */
export function PunchRow({ state = 'idle', label, children, index = 0, animate = false, glyphTitle, decisive = false }) {
  // The answer that decided the verdict is drawn with a 20px glyph; the rest stay at 16px.
  const size = decisive ? 20 : 16;
  // Already answered the same way on the verifying screen: keep the glyph, only fade the new words in (#94).
  const [handed] = useState(() => animate && wasShown(handoffScope(), label, state));
  const inking = animate && !handed;
  return (
    <li
      className={`gl-punch-row gl-state-${state}${inking ? ' gl-ink-in' : ''}${handed ? ' is-handed' : ''}${decisive ? ' is-decisive' : ''}`}
      style={{ '--i': index }}
    >
      <span className="gl-punch-glyph">
        {inking ? <VerdictGlyph state="pending" size={size} className="gl-punch-pending" /> : null}
        <VerdictGlyph state={state} size={size} title={glyphTitle} className={inking ? 'gl-punch-final' : ''} />
      </span>
      <span className="gl-punch-label">{label}</span>
      <span className="gl-punch-answer">{children}</span>
    </li>
  );
}

export function PunchList({ children, label }) {
  return (
    <ul className="gl-punch" aria-label={label}>
      {children}
    </ul>
  );
}
