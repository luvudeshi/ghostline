import React, { useEffect, useState } from 'react';
import { VERDICT_META, flagLabel, flagExplain } from '../lib/report.js';
import { openIssue } from '../lib/api.js';

export function GhostMark({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="ghost-mark">
      <rect x="3" y="7" width="18" height="18" rx="4" className="ghost-mark__before" />
      <rect x="11" y="3" width="18" height="18" rx="4" className="ghost-mark__after" />
      <path d="M15 12.5l3 3 6-6" className="ghost-mark__tick" />
    </svg>
  );
}

export function VerdictPill({ verdict, override = false, size = 'md' }) {
  const meta = VERDICT_META[verdict] || VERDICT_META.skipped;
  return (
    <span className={`pill pill--${meta.tone} pill--${size}`} title={override ? 'Decided by a reviewer' : undefined}>
      <span className="pill__dot" aria-hidden="true" />
      {meta.label}
      {override && <span className="pill__override">reviewed</span>}
    </span>
  );
}

export function FlagChip({ flag }) {
  return (
    <span className={`flag ${flag.hard ? 'flag--hard' : ''}`} title={flagExplain(flag)}>
      {flag.hard && <span className="flag__hard" aria-label="Hard flag: forces a fail" />}
      {flagLabel(flag.code)}
    </span>
  );
}

export function IssueKey({ issueKey, className = '' }) {
  if (!issueKey) return null;
  return (
    <a
      className={`issue-key ${className}`}
      href={`/browse/${issueKey}`}
      target="_top"
      rel="noreferrer"
      onClick={(e) => openIssue(issueKey, e)}
      title={`Open ${issueKey} in Jira`}
    >
      {issueKey}
    </a>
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

export function EmptyState({ title, children, illustration = 'ghost', action }) {
  return (
    <div className="empty">
      <div className="empty__art" aria-hidden="true">
        {illustration === 'check' ? <CheckArt /> : <PairArt />}
      </div>
      <h3 className="empty__title">{title}</h3>
      <div className="empty__body">{children}</div>
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

function PairArt() {
  return (
    <svg viewBox="0 0 160 96" width="160" height="96">
      <rect x="8" y="14" width="80" height="64" rx="8" className="art-before" />
      <rect x="64" y="6" width="80" height="64" rx="8" className="art-after" />
      <circle cx="40" cy="48" r="10" className="art-defect" />
      <circle cx="96" cy="40" r="10" className="art-defect art-defect--ghost" />
      <path d="M90 40l4 4 8-8" className="art-tick" />
    </svg>
  );
}

function CheckArt() {
  return (
    <svg viewBox="0 0 96 96" width="96" height="96">
      <circle cx="48" cy="48" r="36" className="art-after" />
      <path d="M32 49l11 11 22-24" className="art-tick art-tick--big" />
    </svg>
  );
}

export function ProgressBar({ value, label, indeterminate = false }) {
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} aria-label={label}>
      <div className={`progress__fill ${indeterminate ? 'progress__fill--indeterminate' : ''}`} style={{ width: `${Math.max(2, value)}%` }} />
    </div>
  );
}

export function ConfidenceMeter({ value }) {
  if (value === null || value === undefined) return <span className="muted">–</span>;
  const tone = value >= 80 ? 'high' : value >= 60 ? 'mid' : 'low';
  return (
    <span className="conf" title={`Model confidence ${value}%`}>
      <span className="conf__track">
        <span className={`conf__fill conf__fill--${tone}`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </span>
      <span className="conf__num">{value}%</span>
    </span>
  );
}

/** Small toast stack; `toasts` is [{id, tone, text}]. */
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
    <div className={`toast toast--${toast.tone || 'info'}`} role="status">
      <span>{toast.text}</span>
      <button type="button" className="toast__close" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        ×
      </button>
    </div>
  );
}

/** Ticks every `ms` so relative times stay fresh without refetching. */
export function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [ms]);
  return now;
}
