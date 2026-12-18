import React from 'react';
import { IssueKey } from './ui.jsx';
import { Thumb } from './ImagePair.jsx';
import { LoopIcon, VerdictGlyph } from './Icons.jsx';
import { verdictWord } from './copy.js';
import { openIssue } from '../lib/api.js';

/**
 * Came back: a later work item's before photo matches an earlier work item's "fixed" after photo.
 * Reads like a timeline, oldest first: [after photo, closed as Done] then a redline connector with a loop
 * glyph, then [before photo, reported again].
 */
export function RecurrenceChains({ chains, itemsByKey, stubsByKey, onOpen }) {
  if (!chains.length) {
    return <p className="muted">Nothing came back. No new before photo matches an earlier after photo.</p>;
  }
  return (
    <ul className="chains">
      {chains.map((chain) => {
        const times = chain.length - 1;
        return (
          <li key={chain.join('>')} className="chain">
            <ol className="chain__line">
              {chain.map((key, i) => {
                const it = itemsByKey.get(key);
                // Not in the audit (an open work item the recurrence sweep linked): its photo opens the work item.
                const stub = it ? null : stubsByKey?.get(key) || null;
                const photoId = i === 0 ? (it || stub)?.afterId : (it || stub)?.beforeId;
                const role = i === 0 ? 'Closed as Done' : 'Reported again';
                return (
                  <li key={key} className="chain__node">
                    {i > 0 && (
                      <span className="chain__link" role="img" aria-label="came back as">
                        <LoopIcon />
                      </span>
                    )}
                    <figure className={`chain__item ${i === 0 ? 'chain__item--after' : 'chain__item--before'}`}>
                      {it ? (
                        <button type="button" className="chain__photo" onClick={() => onOpen(it)} aria-label={`Show evidence for ${key}`}>
                          <Thumb attachmentId={photoId} alt="" className={i === 0 ? `thumb--${it.verdict}` : 'thumb--before'} />
                        </button>
                      ) : stub && photoId ? (
                        <button type="button" className="chain__photo" onClick={(e) => openIssue(key, e)} aria-label={`Open ${key}`}>
                          <Thumb attachmentId={photoId} alt="" className={i === 0 ? 'thumb--after' : 'thumb--before'} />
                        </button>
                      ) : (
                        <span className="chain__photo chain__photo--none" />
                      )}
                      <figcaption>
                        <IssueKey issueKey={key} />
                        <span className="chain__role">
                          {role}
                          {!it && stub?.open && i > 0 ? ', still open' : null}
                          {it && i > 0 && (
                            <>
                              , <VerdictGlyph verdict={it.verdict} size={12} /> {verdictWord(it.verdict, it.override).toLowerCase()}
                            </>
                          )}
                        </span>
                      </figcaption>
                    </figure>
                  </li>
                );
              })}
            </ol>
            <p className="chain__caption">{times === 1 ? 'Came back once after Done.' : `Came back ${times} times after Done.`}</p>
          </li>
        );
      })}
    </ul>
  );
}

/** Reused photos: the same picture attached as the after photo on several work items. Never an accusation. */
export function ReusedClusters({ clusters, itemsByKey, onOpen }) {
  if (!clusters.length) {
    return <p className="muted">No after photo appears on more than one work item.</p>;
  }
  return (
    <ul className="clusters">
      {clusters.map((keys) => {
        const withPhoto = keys.map((k) => itemsByKey.get(k)).find((it) => it?.afterId);
        // One print per work item that carries the photo (up to 3), offset like copies dealt onto the table.
        const layers = Math.min(3, Math.max(2, keys.length));
        return (
          <li key={keys.join('|')} className="cluster">
            <span className={`cluster__stack cluster__stack--${layers}`} aria-hidden="true">
              {Array.from({ length: layers }, (_, i) => layers - 1 - i).map((depth) =>
                withPhoto ? (
                  <Thumb key={depth} attachmentId={withPhoto.afterId} alt="" className={`cluster__thumb cluster__thumb--${depth}`} />
                ) : (
                  <span key={depth} className={`thumb cluster__thumb cluster__thumb--${depth}`} />
                ),
              )}
            </span>
            <p className="cluster__text">
              Same photo on{' '}
              {keys.map((k, i) => {
                const it = itemsByKey.get(k);
                const sep = i === 0 ? '' : i === keys.length - 1 ? ' and ' : ', ';
                return (
                  <React.Fragment key={k}>
                    {sep}
                    {it ? (
                      <button type="button" className="link-btn" onClick={() => onOpen(it)} title={it.summary}>
                        {k}
                      </button>
                    ) : (
                      <IssueKey issueKey={k} />
                    )}
                  </React.Fragment>
                );
              })}
              .
            </p>
          </li>
        );
      })}
    </ul>
  );
}
