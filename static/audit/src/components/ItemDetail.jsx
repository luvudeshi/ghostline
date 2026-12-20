import React, { useEffect, useRef } from 'react';
import { ImagePair } from './ImagePair.jsx';
import { ConfidenceMeter, IssueKey, VerdictStamp } from './ui.jsx';
import { openIssue } from '../lib/api.js';
import { CloseIcon, LoopIcon, OpenIcon, VerdictGlyph } from './Icons.jsx';
import { agoWords, claimNotAskedReason, flagSentence, flagWords } from './copy.js';
import { detailRegions } from '../lib/regions.js';
import { fullDateTimeWords } from '../lib/dates.js';
import { NOT_ASKED_TEXT } from '../../../panel/src/lib/status.js';

/** The "Matches the comment?" answer as a glyph and a word (the same words as the review queue). */
const CLAIM_ANSWERS = {
  yes: { tone: 'pass', word: 'Yes' },
  no: { tone: 'fail', word: 'No' },
  uncertain: { tone: 'uncertain', word: 'Unsure' },
};

/**
 * The first punch row: what the technician wrote when closing the work item, quoted, with the answer to "Matches the
 * comment?" in the glyph column. The contrast between the claim and the photo below it is the audit's point. Rows
 * written before claims were stored leave the row out (no empty quote marks). A question that was never asked says
 * why ("Not needed: a photo check failed") with no glyph, as the issue panel does.
 */
function ClaimRow({ item }) {
  if (!item.claimRecorded) return null;
  const notAsked = item.claim ? claimNotAskedReason(item) : null;
  const answer = item.claim && !notAsked ? CLAIM_ANSWERS[item.evidence?.answers?.claimSupported] : null;
  return (
    <div className="punch__row punch__row--claim">
      <dt>
        {answer ? <VerdictGlyph verdict={answer.tone} /> : <span className="punch__blank" />}
        What the technician wrote
      </dt>
      <dd>
        {item.claim ? (
          <>
            <blockquote className="claim">
              <p>&ldquo;{item.claim}&rdquo;</p>
            </blockquote>
            {answer && (
              <p className="claim__answer">
                Matches the comment? <span className={`answer answer--${answer.tone}`}>{answer.word}</span>
              </p>
            )}
            {notAsked && (
              <p className="claim__answer">
                Matches the comment? <span className="muted">{NOT_ASKED_TEXT[notAsked] || 'Not checked'}</span>
              </p>
            )}
          </>
        ) : (
          <span className="muted">No resolution comment</span>
        )}
      </dd>
    </div>
  );
}

/**
 * Evidence for one audited work item, opened inline (below the wall, or under its list row).
 * Jira sizes Custom UI iframes to their content, so fixed drawers would render off-screen; inline always
 * appears where the user clicked. Header: the compact review stamp, the key and the summary. Left: the compare
 * on the lightbox plate. Right: the punch list (glyph column, label, answer), led by what the technician wrote.
 */
export function ItemDetail({ item, onClose, scrollOnOpen = false }) {
  const ref = useRef(null);
  // The row or tile that opened the evidence. Close and Escape remove the focused button with the evidence, so focus
  // goes back to the opener instead of falling to the top of the page.
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement);
  useEffect(
    () => () => {
      const el = opener.current;
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && el && el !== document.body && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true });
    },
    [],
  );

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

  const checked = item.verdict !== 'skipped';
  const closed = agoWords(item.resolvedAt);

  return (
    <div className={`detail detail--${item.verdict}`} ref={ref} id={`detail-${item.issueKey}`} role="region" aria-label={`Evidence for ${item.issueKey}`}>
      <header className="detail__head">
        <div className="detail__title">
          <VerdictStamp verdict={item.verdict} override={item.override} />
          <IssueKey issueKey={item.issueKey} />
          <h3>{item.summary || 'Untitled work item'}</h3>
        </div>
        <button type="button" className="btn btn--subtle btn--sm" onClick={onClose} aria-label={`Close evidence for ${item.issueKey}`}>
          <CloseIcon />
          Close
        </button>
      </header>

      <div className="detail__body">
        <ImagePair beforeId={item.beforeId} afterId={item.afterId} verdict={item.verdict} regions={detailRegions(item)} />

        <div className="detail__side">
          <dl className="punch punch--glyphs">
            <ClaimRow item={item} />

            <div className="punch__row">
              <dt>
                <VerdictGlyph verdict={item.verdict} />
                What the photos show
              </dt>
              <dd>
                {item.reasons.length ? (
                  <ul className="punch__list">
                    {item.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted">
                    {checked ? 'Ghostline recorded no description for this work item.' : 'Not checked: verification did not complete for this work item. Run the audit again to retry it.'}
                  </span>
                )}
              </dd>
            </div>

            {checked && (
              <div className="punch__row">
                <dt>
                  <VerdictGlyph verdict={item.flags.some((f) => f.hard) ? 'fail' : item.flags.length ? 'uncertain' : 'pass'} />
                  Photo checks
                </dt>
                <dd>
                  {item.flags.length ? (
                    <ul className="punch__checks">
                      {item.flags.map((f, i) => {
                        const w = flagWords(f);
                        return (
                          <li key={`${f.code}-${i}`}>
                            <VerdictGlyph verdict={f.hard ? 'fail' : 'uncertain'} />
                            <span>
                              <strong>{w.label}.</strong> {flagSentence(f)}
                              {f.hard && <span className="muted"> This check fails the fix on its own.</span>}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <span className="punch__ok">
                      <VerdictGlyph verdict="pass" />
                      Capture time, reuse and location look right.
                    </span>
                  )}
                </dd>
              </div>
            )}

            {checked && (
              <div className="punch__row">
                <dt>
                  <span className="punch__blank" />
                  Certainty
                </dt>
                <dd>
                  <ConfidenceMeter value={item.confidence} />
                  {item.override && <span className="muted">, then decided by a reviewer</span>}
                </dd>
              </div>
            )}

            <div className="punch__row">
              <dt>
                <span className="punch__blank" />
                {closed ? 'Closed as Done' : 'Closed by'}
              </dt>
              <dd>
                {closed ? (
                  <time dateTime={item.resolvedAt} title={fullDateTimeWords(item.resolvedAt) || undefined}>
                    {closed}, by {item.assignee}
                  </time>
                ) : (
                  item.assignee
                )}
              </dd>
            </div>

            {item.recurrenceOf.length > 0 && (
              <div className="punch__row">
                <dt>
                  <LoopIcon className="punch__loop" />
                  Came back from
                </dt>
                <dd className="keys">
                  {item.recurrenceOf.map((k) => (
                    <IssueKey key={k} issueKey={k} />
                  ))}
                </dd>
              </div>
            )}
          </dl>

          <div className="detail__foot">
            <button type="button" className="btn" onClick={(e) => openIssue(item.issueKey, e)}>
              <OpenIcon />
              Open {item.issueKey} in Jira
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
