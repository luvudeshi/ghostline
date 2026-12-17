import React, { useEffect, useRef } from 'react';
import { ImagePair } from './ImagePair.jsx';
import { ConfidenceMeter, FlagChip, IssueKey, VerdictPill } from './ui.jsx';
import { flagExplain, flagLabel } from '../lib/report.js';
import { openIssue } from '../lib/api.js';

/** Slide-over with the evidence for one audited work item. */
export function ItemDrawer({ item, onClose, onPrev, onNext }) {
  const panelRef = useRef(null);

  useEffect(() => {
    if (!item) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') return onClose();
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return undefined; // e.g. the ghost slider
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        onNext?.();
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        onPrev?.();
      }
      return undefined;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose, onNext, onPrev]);

  const itemKey = item?.issueKey;
  useEffect(() => {
    if (itemKey && panelRef.current) {
      panelRef.current.focus({ preventScroll: true });
      panelRef.current.scrollTop = 0;
    }
  }, [itemKey]);

  if (!item) return null;

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label={`Evidence for ${item.issueKey}`}>
      <button type="button" className="drawer__scrim" aria-label="Close" onClick={onClose} />
      <aside className="drawer__panel" ref={panelRef} tabIndex={-1}>
        <header className="drawer__head">
          <div className="drawer__title">
            <IssueKey issueKey={item.issueKey} />
            <VerdictPill verdict={item.verdict} override={item.override} />
          </div>
          <div className="drawer__nav">
            <button type="button" className="btn btn--subtle btn--sm" onClick={onPrev} disabled={!onPrev} aria-label="Previous item">
              ↑
            </button>
            <button type="button" className="btn btn--subtle btn--sm" onClick={onNext} disabled={!onNext} aria-label="Next item">
              ↓
            </button>
            <button type="button" className="btn btn--subtle btn--sm" onClick={onClose} aria-label="Close drawer">
              ✕
            </button>
          </div>
        </header>
        <h2 className="drawer__summary">{item.summary || 'Untitled work item'}</h2>
        <dl className="drawer__meta">
          <div>
            <dt>Assignee</dt>
            <dd>{item.assignee}</dd>
          </div>
          <div>
            <dt>Confidence</dt>
            <dd>
              <ConfidenceMeter value={item.confidence} />
            </dd>
          </div>
          {item.recurrenceOf.length > 0 && (
            <div>
              <dt>Came back from</dt>
              <dd className="keys">
                {item.recurrenceOf.map((k) => (
                  <IssueKey key={k} issueKey={k} />
                ))}
              </dd>
            </div>
          )}
        </dl>

        <ImagePair beforeId={item.beforeId} afterId={item.afterId} />

        <section className="drawer__section">
          <h3>Why Ghostline decided this</h3>
          {item.reasons.length ? (
            <ol className="reasons">
              {item.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ol>
          ) : (
            <p className="muted">No model reasons recorded for this item.</p>
          )}
        </section>

        {item.flags.length > 0 && (
          <section className="drawer__section">
            <h3>Forensic flags</h3>
            <ul className="flag-list">
              {item.flags.map((f, i) => (
                <li key={`${f.code}-${i}`}>
                  <FlagChip flag={f} />
                  <span>
                    {flagExplain(f) || flagLabel(f.code)}
                    {f.hard && <em className="muted"> Hard flag: forces a fail without asking the model.</em>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <footer className="drawer__foot">
          <button type="button" className="btn btn--primary" onClick={(e) => openIssue(item.issueKey, e)}>
            Open {item.issueKey} in Jira
          </button>
          <span className="muted small">Use ↑ ↓ to step through items, Esc to close.</span>
        </footer>
      </aside>
    </div>
  );
}
