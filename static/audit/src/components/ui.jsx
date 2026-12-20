import React, { useEffect, useState } from 'react';
import { openIssue } from '../lib/api.js';
import { certaintyWord, flagSentence, flagWords, verdictWord } from './copy.js';
import { CloseIcon, GhostGlyph, VerdictGlyph } from './Icons.jsx';

/** Wordmark mark: the ghost glyph (two offset frames, the back one in blueline). Kept as GhostMark for existing callers. */
export function GhostMark({ size = 20 }) {
  return <GhostGlyph size={size} />;
}

/** The shared status lozenge (Blueline v2 3.3): 12px shape glyph, then the word. Tint body, 1px inset edge. */
export function VerdictPill({ verdict, override = false, size = 'md' }) {
  const v = ['pass', 'fail', 'uncertain'].includes(verdict) ? verdict : 'skipped';
  return (
    <span className={`lozenge lozenge--${v} lozenge--${size}`} title={override ? 'Decided by a reviewer' : undefined}>
      <VerdictGlyph verdict={v} size={12} />
      {verdictWord(v, override)}
    </span>
  );
}

/**
 * The compact review stamp (Blueline v2 2.3): the verdict drawn as a drafted stamp, glyph plus word inside a
 * single rule in the verdict ink, on the verdict wash. Square and never rotated. The full stamp lives in the issue
 * panel; the audit shows this compact one in the evidence header.
 */
export function VerdictStamp({ verdict, override = false }) {
  const v = ['pass', 'fail', 'uncertain'].includes(verdict) ? verdict : 'skipped';
  return (
    <span className={`stamp stamp--compact stamp--${v}`} title={override ? 'Decided by a reviewer' : undefined}>
      <VerdictGlyph verdict={v} size={20} />
      <span className="stamp__word">{verdictWord(v, override)}</span>
    </span>
  );
}

/** A photo check (forensic flag) as a small tag. Hard checks fail the fix on their own and carry the square glyph. */
export function FlagChip({ flag }) {
  const w = flagWords(flag);
  return (
    <span className={`check-tag ${flag.hard ? 'check-tag--hard' : ''}`} title={flagSentence(flag) || undefined}>
      <VerdictGlyph verdict={flag.hard ? 'fail' : 'uncertain'} size={12} />
      {w.label}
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

/**
 * Pending indicator: a dotted circle being traced. Not a spinner. Inside a button whose own text already says what
 * is happening, pass `decorative`: a labelled status inside the button would double its name ("Checking Checking").
 */
export function Spinner({ label = 'Loading', decorative = false }) {
  if (decorative) {
    return (
      <span className="tracing" aria-hidden="true">
        <VerdictGlyph verdict="pending" />
      </span>
    );
  }
  return (
    <span className="tracing" role="status" aria-label={label}>
      <VerdictGlyph verdict="pending" />
    </span>
  );
}

export function LoadingBlock({ label = 'Loading' }) {
  return (
    <div className="loading-line" role="status">
      <VerdictGlyph verdict="pending" />
      <span>{label}</span>
    </div>
  );
}

/** "<what> didn't load. <reason>." (the error pattern every Ghostline app shares), then one secondary Try again. */
export function errorText(error, what) {
  const raw = String(error?.message || error || '').trim();
  const reason = raw && !/[.!?…]$/.test(raw) ? `${raw}.` : raw;
  if (!what) return reason;
  return reason ? `${what} didn't load. ${reason}` : `${what} didn't load.`;
}

export function ErrorBanner({ error, onRetry, what }) {
  if (!error) return null;
  return (
    <div className="banner banner--error" role="alert">
      <VerdictGlyph verdict="fail" />
      <span className="banner__text">{errorText(error, what)}</span>
      {onRetry && (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Empty states invite one action and say what will appear. Left aligned, no illustration. */
export function EmptyState({ title, children, action }) {
  return (
    <div className="empty">
      <h2 className="empty__title">{title}</h2>
      <div className="empty__body">{children}</div>
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

/**
 * Ruler progress: a 0 to 100 ruler with minor ticks every 10, filled in graphite. Never faked:
 * when there is no denominator yet it shows an empty dotted ruler.
 */
export function ProgressBar({ value, label, indeterminate = false }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div
      className={`ruler-progress ${indeterminate ? 'ruler-progress--waiting' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(v)}
      aria-label={label}
    >
      <div className="ruler-progress__track">{!indeterminate && <div className="ruler-progress__fill" style={{ width: `${v}%` }} />}</div>
      <div className="ruler-progress__ticks" aria-hidden="true" />
    </div>
  );
}

/** Certainty in words first, the number second. */
export function ConfidenceMeter({ value, showNumber = true }) {
  const word = certaintyWord(value);
  if (!word) return <span className="muted">Not rated</span>;
  return (
    <span className="certainty" title={`Certainty of the visual check: ${value}%`}>
      {word}
      {showNumber && ','}
      {showNumber && (
        <span className="certainty__num" data-gl-numeric>
          {' '}
          {value}%
        </span>
      )}
    </span>
  );
}

/** Small toast stack outside Jira; inside Jira, App uses native flags. `toasts` is [{id, tone, text}]. */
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
  const glyph = toast.tone === 'error' ? 'fail' : toast.tone === 'success' ? 'pass' : 'pending';
  return (
    <div className={`toast toast--${toast.tone || 'info'}`}>
      <VerdictGlyph verdict={glyph} />
      <span>{toast.text}</span>
      <button type="button" className="toast__close" aria-label="Dismiss message" onClick={() => onDismiss(toast.id)}>
        <CloseIcon />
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
