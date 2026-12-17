import React, { useEffect, useRef } from 'react';
import { ImagePair } from './ImagePair.jsx';
import { ConfidenceMeter, FlagChip, IssueKey, VerdictPill } from './ui.jsx';
import { flagExplain, flagLabel } from '../lib/report.js';
import { openIssue } from '../lib/api.js';

/**
 * Evidence for one audited work item, expanded inline under its table row.
 * (Jira sizes Custom UI iframes to their content, so fixed overlays/drawers would render off-screen;
 * inline expansion always appears where the user clicked.)
 */
export function ItemDetail({ item, onClose, scrollOnOpen = false }) {
  const ref = useRef(null);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (scrollOnOpen && ref.current?.scrollIntoView) {
      try {
        ref.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        ref.current.scrollIntoView();
      }
    }
  }, [item.issueKey, scrollOnOpen]);

  return (
    <div className="detail" ref={ref} id={`detail-${item.issueKey}`}>
      <header className="detail__head">
        <div className="detail__title">
          <IssueKey issueKey={item.issueKey} />
          <VerdictPill verdict={item.verdict} override={item.override} />
          <h3>{item.summary || 'Untitled work item'}</h3>
        </div>
        <button type="button" className="btn btn--subtle btn--sm" onClick={onClose} aria-label={`Close evidence for ${item.issueKey}`}>
          Close
        </button>
      </header>

      <div className="detail__body">
        <ImagePair beforeId={item.beforeId} afterId={item.afterId} />
        <div className="detail__side">
          <dl className="detail__meta">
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

          <h4>Why Ghostline decided this</h4>
          {item.reasons.length ? (
            <ol className="reasons">
              {item.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ol>
          ) : (
            <p className="muted">{item.verdict === 'skipped' ? 'Skipped: this work item has no usable before + after photo pair.' : 'No model reasons recorded for this item.'}</p>
          )}

          {item.flags.length > 0 && (
            <>
              <h4>Forensic flags</h4>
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
            </>
          )}

          <div className="detail__foot">
            <button type="button" className="btn btn--primary" onClick={(e) => openIssue(item.issueKey, e)}>
              Open {item.issueKey} in Jira
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
