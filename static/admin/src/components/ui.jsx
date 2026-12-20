import React, { useEffect } from 'react';
import { Glyph } from './Icons.jsx';

export { GhostMark } from './Icons.jsx';

/**
 * The pending indicator: a dotted circle being traced (never a spinner). Every use sits inside a button whose
 * own text (or aria-label) already says what is happening, so it is hidden from assistive tech: a labelled
 * status inside the button would double its name ("Saving Saving"). `label` is kept for the call sites' clarity.
 */
export function Spinner({ label = 'Loading' }) {
  return (
    <span className="tracing" aria-hidden="true">
      <Glyph tone="pending" />
    </span>
  );
}

export function LoadingBlock({ label = 'Loading' }) {
  return (
    <div className="loading-block" role="status">
      <Glyph tone="pending" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="notice notice--fail" role="alert">
      <Glyph tone="fail" />
      <p className="notice__text">
        <strong>Ghostline settings didn’t load.</strong> {String(error.message || error)}
      </p>
      {onRetry && (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** A ruled section of the settings sheet (no card). The anchor id lets the nav scroll to it. */
export function Section({ id, title, description, aside, children }) {
  return (
    <section id={id} className="sheet" aria-labelledby={`${id}-title`}>
      <header className="sheet__head">
        <div className="sheet__titles">
          <h2 id={`${id}-title`}>{title}</h2>
          {description && <p className="sheet__desc">{description}</p>}
        </div>
        {aside && <div className="sheet__aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

/** ok: true (done) | false (to do) | null (manual / unknown) | 'warn' | 'pending' */
export function StatusDot({ ok, label, className = '', style }) {
  const tone = ok === true ? 'pass' : ok === false ? 'fail' : ok === 'warn' ? 'review' : ok === 'pending' ? 'pending' : ok === 'todo' ? 'todo' : 'idle';
  return (
    <span className={`status-glyph ${className}`} role="img" aria-label={label || tone} style={style}>
      <Glyph tone={tone} />
    </span>
  );
}

/** Jira-shaped lozenge, sentence case. tone: neutral | pass | fail | review | pending */
export function Pill({ tone = 'neutral', children, title }) {
  return (
    <span className={`lozenge lozenge--${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Field({ label, hint, htmlFor, error, errorId, children, as = 'div' }) {
  const Tag = as;
  const LabelTag = as === 'fieldset' ? 'legend' : 'label';
  return (
    <Tag className={`field ${error ? 'field--error' : ''}`}>
      <LabelTag className="field__label" {...(LabelTag === 'label' && htmlFor ? { htmlFor } : {})}>
        {label}
      </LabelTag>
      {children}
      {error ? (
        <p className="field__error" id={errorId}>
          <Glyph tone="fail" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p className="field__hint">{hint}</p>
      ) : null}
    </Tag>
  );
}

/** Render `backticked` fragments of resolver messages as code (set in Barlow on the vellum mat). */
export function withCode(text) {
  const parts = String(text ?? '').split('`');
  return parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : <React.Fragment key={i}>{p}</React.Fragment>));
}

export function Toasts({ toasts, onDismiss }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <Toast key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function Toast({ toast, onDismiss }) {
  useEffect(() => {
    const h = setTimeout(() => onDismiss(toast.id), toast.tone === 'error' ? 7000 : 4000);
    return () => clearTimeout(h);
  }, [toast.id, toast.tone, onDismiss]);
  const tone = toast.tone === 'error' ? 'fail' : toast.tone === 'success' ? 'pass' : 'idle';
  return (
    <div className={`toast toast--${tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
      <Glyph tone={tone} />
      <span className="toast__text">{withCode(toast.text)}</span>
      <button type="button" className="toast__close" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="icon">
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}

export const fmtInt = (n) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US') : '–');
export const fmtUsd = (n, digits = 2) =>
  Number.isFinite(Number(n)) ? `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : '–';
export function fmtMs(ms) {
  const n = Number(ms);
  if (ms == null || !Number.isFinite(n)) return '–';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} s`;
}
export function fmtWhen(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const diff = Date.now() - t;
  if (diff < 60_000) return 'just now';
  const ago = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (diff < 3_600_000) return ago(Math.max(1, Math.round(diff / 60_000)), 'minute');
  if (diff < 86_400_000) return ago(Math.max(1, Math.round(diff / 3_600_000)), 'hour');
  const days = Math.round(diff / 86_400_000);
  if (days < 14) return ago(days, 'day');
  // A date-only label in the user's locale; the year only when it is not this year.
  const d = new Date(t);
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleString(undefined, opts);
}
export function fmtMonth(month, opts = { month: 'long', year: 'numeric' }) {
  const [y, m] = String(month || '').split('-').map(Number);
  if (!y || !m) return month || '';
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}

/** "FAC", "FAC and FLEET", "FAC, FLEET and BLD", "FAC, FLEET, BLD and 4 more" */
export function listKeys(keys, max = 3) {
  const k = keys || [];
  if (!k.length) return '';
  if (k.length === 1) return k[0];
  if (k.length <= max) return `${k.slice(0, -1).join(', ')} and ${k[k.length - 1]}`;
  return `${k.slice(0, max).join(', ')} and ${k.length - max} more`;
}
