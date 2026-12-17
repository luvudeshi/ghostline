import React from 'react';
import { IssueKey, VerdictPill } from './ui.jsx';
import { Thumb } from './ImagePair.jsx';

/**
 * Recurrence chains: a later ticket's BEFORE photo matches an earlier ticket's "fixed" AFTER photo,
 * i.e. the same broken thing came back. Rendered oldest -> newest.
 */
export function RecurrenceChains({ chains, itemsByKey, onOpen }) {
  if (!chains.length) {
    return <p className="muted">No recurrences found: no new ticket's before photo matches an earlier "fixed" after photo.</p>;
  }
  return (
    <ul className="chains">
      {chains.map((chain) => (
        <li key={chain.join('>')} className="chain">
          <span className="chain__count">{chain.length - 1}× came back</span>
          <ol className="chain__links">
            {chain.map((key, i) => {
              const it = itemsByKey.get(key);
              return (
                <li key={key} className="chain__node">
                  {i > 0 && (
                    <span className="chain__arrow" aria-label="came back as">
                      <svg width="28" height="12" viewBox="0 0 28 12" aria-hidden="true">
                        <path d="M0 6h24M19 1l5 5-5 5" />
                      </svg>
                    </span>
                  )}
                  <div className="chain__card" title={it?.summary || key}>
                    <IssueKey issueKey={key} />
                    {it ? (
                      <button type="button" className="chain__evidence" onClick={() => onOpen(it)} aria-label={`Show evidence for ${key}`}>
                        <VerdictPill verdict={it.verdict} size="sm" />
                      </button>
                    ) : (
                      <span className="pill pill--neutral pill--sm">{i < chain.length - 1 ? 'Closed as Done' : 'Reported again'}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </li>
      ))}
    </ul>
  );
}

/** Reused-photo clusters: the same image (dHash within threshold) attached as proof on several tickets. */
export function ReusedClusters({ clusters, itemsByKey, onOpen }) {
  if (!clusters.length) {
    return <p className="muted">No photo was reused as proof across work items.</p>;
  }
  return (
    <div className="clusters">
      {clusters.map((keys) => {
        const withPhoto = keys.map((k) => itemsByKey.get(k)).find((it) => it?.afterId);
        return (
          <div key={keys.join('|')} className="cluster">
            {withPhoto ? <Thumb attachmentId={withPhoto.afterId} alt={`Photo reused across ${keys.length} tickets`} /> : <span className="thumb thumb--empty" />}
            <div className="cluster__body">
              <strong>Same photo on {keys.length} tickets</strong>
              <div className="keys">
                {keys.map((k) => {
                  const it = itemsByKey.get(k);
                  return it ? (
                    <button key={k} type="button" className="key-chip" onClick={() => onOpen(it)} title={it.summary}>
                      {k}
                    </button>
                  ) : (
                    <IssueKey key={k} issueKey={k} className="key-chip" />
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
