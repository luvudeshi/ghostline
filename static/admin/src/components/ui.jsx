import React, { useEffect } from 'react';

export function GhostMark({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="ghost-mark">
      <rect x="3" y="7" width="18" height="18" rx="4" className="ghost-mark__before" />
      <rect x="11" y="3" width="18" height="18" rx="4" className="ghost-mark__after" />
      <path d="M15 12.5l3 3 6-6" className="ghost-mark__tick" />
    </svg>
  );
}

export function Spinner({ label = 'Loading' }) {
  return (
    <span className="spinner" role="status" aria-label={label}>
      <span className="spinner__ring" />
    </span>
  );
}

export function LoadingBlock({ label = 'Loading…' }) {
  return (
    <div className="loading-block">
      <Spinner label={label} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="banner banner--error" role="alert">
      <strong>Something went wrong.</strong> <span>{String(error.message || error)}</span>
      {onRetry && (
        <button type="button" className="btn btn--subtle btn--sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Card with an anchor id so the side nav can scroll to it. */
export function Section({ id, title, description, aside, children }) {
  return (
    <section id={id} className="card section" aria-labelledby={`${id}-title`}>
      <div className="card__head card__head--wrap">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {description && <p className="section__desc">{description}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** ok: true (green) | false (red) | null (neutral, manual/unknown) | 'warn' */
export function StatusDot({ ok, label }) {
  const tone = ok === true ? 'ok' : ok === false ? 'bad' : ok === 'warn' ? 'warn' : 'idle';
  return (
    <span className={`status-dot status-dot--${tone}`} role="img" aria-label={label || tone}>
      {tone === 'ok' && (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M4 8.5l2.5 2.5L12 5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {tone === 'bad' && (
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M5 5l6 6M11 5l-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {tone === 'warn' && <span aria-hidden="true">!</span>}
      {tone === 'idle' && <span aria-hidden="true">·</span>}
    </span>
  );
}

export function Pill({ tone = 'neutral', children, title }) {
  return (
    <span className={`apill apill--${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Field({ label, hint, htmlFor, error, children }) {
  return (
    <div className={`field ${error ? 'field--error' : ''}`}>
      <label className="field__label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? <p className="field__error">{error}</p> : hint ? <p className="field__hint">{hint}</p> : null}
    </div>
  );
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
  return (
    <div className={`toast toast--${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
      <span>{toast.text}</span>
      <button type="button" className="toast__close" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        ×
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
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
export function fmtMonth(month) {
  const [y, m] = String(month || '').split('-').map(Number);
  if (!y || !m) return month || '';
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
