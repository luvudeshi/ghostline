import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, loadImage } from '../lib/api.js';
import { normalizeItem } from '../lib/report.js';
import { ImagePair, Thumb } from './ImagePair.jsx';
import { Marks } from './Marks.jsx';
import { ConfidenceMeter, EmptyState, ErrorBanner, FlagChip, IssueKey, LoadingBlock, VerdictPill } from './ui.jsx';
import { RefreshIcon, VerdictGlyph } from './Icons.jsx';
import { certaintyWord, flagSentence, flagWords, queueWords } from './copy.js';
import { countersign, decisionToast, holdMs, prefersReducedMotion, skipsHold } from '../lib/reviewSign.js';
import { dropDecided, forgetDecision, markDeciding, markSaved } from '../lib/reviewDecided.js';
import './review-sign.css';

/**
 * Review queue: every verification Ghostline was not sure about (ghostlineStatus = uncertain).
 * A list on the left, the wipe compare and the decision on the right. Approve and Reject carry equal weight,
 * because the decision tunes Ghostline and the UI must not steer it.
 * Shortcuts: A approve, R reject, J/K next/previous, arrow keys move the wipe.
 * After a decision the decided item holds for 900ms and is countersigned (the compact review stamp seats on the
 * compare, the row takes the decision and folds away), then the next item opens. J, K, A, R or a row click skip it.
 */
/** The three questions, worded exactly as in the issue panel's punch list (glossary, design system 11). */
const CHECKS = [
  ['samePlace', 'Same place?'],
  ['defectResolved', 'Fixed?'],
  ['claimSupported', 'Matches the comment?'],
];
const ANSWER_WORDS = {
  yes: { word: 'Yes', tone: 'pass' },
  no: { word: 'No', tone: 'fail' },
  uncertain: { word: 'Unsure', tone: 'uncertain' },
};
const NOT_CHECKED = { word: 'Not checked', tone: 'skipped' };

export function ReviewTab({ projectKey, projects, ready = true, toast, onCountChange, onDecided, reloadToken = 0 }) {
  const [scope, setScope] = useState(projectKey || '');
  const reqRef = useRef(0);
  // Items decided here, kept out of a load that may have read the queue before the decision was saved.
  const decidedRef = useRef(new Map());
  const [queue, setQueue] = useState(null);
  const [more, setMore] = useState(false); // older work items wait beyond the ones listed
  const [loadedScope, setLoadedScope] = useState(''); // the project the listed queue was loaded for ('' = all)
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(() => new Set());
  const [notes, setNotes] = useState({}); // issueKey -> draft note (survives an optimistic remove + restore)
  const [selectedKey, setSelectedKey] = useState(null);
  const setNote = useCallback((key, v) => setNotes((n) => ({ ...n, [key]: v })), []);
  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const focusStageNext = useRef(false);
  // The countersigned item: already gone from the queue (so the counts are right), still on screen for the hold.
  const [leaving, setLeaving] = useState(null); // { item, at, note, sign, reduced }
  const leaveTimer = useRef(null);
  const leavingKey = useRef(null);
  const endHold = useCallback(() => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
    leavingKey.current = null;
    setLeaving(null);
  }, []);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  useEffect(() => {
    if (projectKey) setScope(projectKey);
  }, [projectKey]);

  const load = useCallback(async () => {
    if (!ready) return;
    const req = ++reqRef.current;
    setLoading(true);
    try {
      const { items: rows, more: cut } = await api.listReviewQueue(scope || undefined);
      if (req !== reqRef.current) return; // a newer scope was requested meanwhile
      setMore(cut);
      setLoadedScope(scope);
      setQueue(
        dropDecided(rows, decidedRef.current, req).map((r) => ({
          ...normalizeItem(r),
          projectKey: r.projectKey || String(r.issueKey || '').split('-')[0],
          // false: already closed as Done (an audit item), so a decision settles the verdict and gates nothing.
          open: typeof r.open === 'boolean' ? r.open : null,
          defectLabel: r.defectLabel || r.baseline?.defectLabel || '',
          // The three questions the model answered: the reviewer sees which one was unclear.
          samePlace: r.samePlace ?? null,
          defectResolved: r.defectResolved ?? null,
          claimSupported: r.claimSupported ?? null,
          resolutionComment: r.resolutionComment ?? null,
          // Region boxes in the analysed image space, drawn as marks on the compare.
          defectBox: r.defectBox ?? null,
          beforeSize: r.beforeSize ?? null,
          afterRegionBox: r.afterRegionBox ?? null,
          remainingDefectBox: r.remainingDefectBox ?? null,
          afterSize: r.afterSize ?? null,
        })),
      );
      setError(null);
    } catch (e) {
      if (req === reqRef.current) setError(e);
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, [scope, ready]);

  useEffect(() => {
    load();
  }, [load]);

  // The queue changes outside this tab (an audit marks items Needs review, a fix is checked in a work item):
  // reload when the token changes. Not on mount: the load above is already running.
  const seenToken = useRef(reloadToken);
  useEffect(() => {
    if (reloadToken === seenToken.current) return;
    seenToken.current = reloadToken;
    load();
  }, [reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (queue) onCountChange?.(queue.length, more, { keys: queue.map((q) => q.issueKey), more, scope: loadedScope });
  }, [queue, more, loadedScope, onCountChange]);

  const sorted = useMemo(() => (queue ? [...queue].sort(byCertainty) : []), [queue]);
  const projectNames = useMemo(() => new Map((projects || []).map((p) => [p.key, p.name])), [projects]);
  const selected = sorted.find((q) => q.issueKey === selectedKey) || sorted[0] || null;
  const selectedIndex = selected ? sorted.indexOf(selected) : -1;
  // What the list and the detail draw: the queue, plus the countersigned item while it holds.
  // It keeps the row it had (by position, not by re-sorting, so equal certainties never swap places mid-hold).
  const listed = useMemo(() => {
    if (!leaving || sorted.some((q) => q.issueKey === leaving.item.issueKey)) return sorted;
    const copy = [...sorted];
    copy.splice(Math.min(leaving.at, copy.length), 0, leaving.item);
    return copy;
  }, [sorted, leaving]);
  const shown = leaving ? leaving.item : selected;

  // While the reviewer looks at one item, fetch the next one's photos, so after the countersign it opens on photos.
  const upNext = selectedIndex >= 0 ? sorted[selectedIndex + 1] : null;
  useEffect(() => {
    for (const id of [upNext?.beforeId, upNext?.afterId]) if (id) loadImage(id).catch(() => {});
  }, [upNext?.beforeId, upNext?.afterId]);

  const decide = async (item, decision, note) => {
    // optimistic: remove the row right away, put it back if the resolver fails
    const index = queue.findIndex((q) => q.issueKey === item.issueKey);
    const sortedIdx = sorted.findIndex((q) => q.issueKey === item.issueKey);
    const next = sorted[sortedIdx + 1] || sorted[sortedIdx - 1] || null;
    setQueue((q) => q.filter((x) => x.issueKey !== item.issueKey));
    setSelectedKey(next?.issueKey || null);
    focusStageNext.current = true;
    // Countersign: the decided item stays on screen with the stamp, then the next one opens.
    const reduced = prefersReducedMotion();
    clearTimeout(leaveTimer.current);
    // The note stays in the box for the hold, even once it is saved and the draft is cleared.
    setLeaving({ item, at: Math.max(sortedIdx, 0), note: notes[item.issueKey] ?? note, sign: countersign(decision, new Date()), reduced });
    leaveTimer.current = setTimeout(endHold, holdMs(reduced));
    leavingKey.current = item.issueKey;
    setPending((p) => new Set(p).add(item.issueKey));
    markDeciding(decidedRef.current, item.issueKey);
    try {
      const res = await api.submitReview(item.issueKey, decision, note);
      if (res && res.ok === false) throw new Error('The decision was not saved. Try again.');
      markSaved(decidedRef.current, item.issueKey, reqRef.current);
      onDecided?.(item.issueKey, decision);
      setNotes((n) => {
        const { [item.issueKey]: _drop, ...rest } = n;
        return rest;
      });
      // A rejection says "stays blocked" only where Jira blocks Done (res.doneBlocked).
      toast('success', decisionToast(item, decision, res));
    } catch (e) {
      // Not saved: no countersignature. Put the item back and open it, as before.
      forgetDecision(decidedRef.current, item.issueKey);
      if (leavingKey.current === item.issueKey) endHold();
      setQueue((q) => {
        if (q.some((x) => x.issueKey === item.issueKey)) return q;
        const copy = [...q];
        copy.splice(Math.min(Math.max(index, 0), copy.length), 0, item);
        return copy;
      });
      setSelectedKey(item.issueKey);
      toast('error', `${item.issueKey}: ${e.message || 'The decision was not saved. Try again.'}`);
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(item.issueKey);
        return n;
      });
    }
  };

  // After a decision, the next item opens with focus on the compare area.
  // The photos load asynchronously, so wait (briefly) for the wipe grip to exist before focusing it.
  useEffect(() => {
    if (!focusStageNext.current) return undefined;
    focusStageNext.current = false;
    let tries = 0;
    let timer = null;
    const attempt = () => {
      const grip = stageRef.current?.querySelector?.('[role="slider"]');
      if (grip) grip.focus({ preventScroll: true });
      else if (tries++ < 12) timer = setTimeout(attempt, 150);
      else rootRef.current?.querySelector?.('.review__detail .segmented__btn')?.focus({ preventScroll: true });
    };
    attempt();
    return () => clearTimeout(timer);
  }, [shown?.issueKey]);

  // J/K move through the list. A/R are handled by the detail (it owns the note and the reject confirmation).
  const actions = useRef({});
  useEffect(() => {
    const onKey = (e) => {
      const root = rootRef.current;
      if (!root || root.offsetParent === null) return; // tab hidden
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (leaving && skipsHold(k)) {
        // During the countersign hold these keys skip to the next item; they never act on one not yet seen.
        endHold();
        e.preventDefault();
      } else if (k === 'j' || k === 'k') {
        if (!sorted.length) return;
        const i = Math.max(0, Math.min(sorted.length - 1, selectedIndex + (k === 'j' ? 1 : -1)));
        setSelectedKey(sorted[i].issueKey);
        e.preventDefault();
      } else if (k === 'a' && actions.current.approve) {
        actions.current.approve();
        e.preventDefault();
      } else if (k === 'r' && actions.current.reject) {
        actions.current.reject();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sorted, selectedIndex, leaving, endHold]);

  return (
    <div ref={rootRef} className="review-root">
      <div className="runbar">
        <div className="runbar__field">
          <label className="runbar__label" htmlFor="review-scope">
            Show
          </label>
          <select
            id="review-scope"
            className="select"
            value={scope}
            onChange={(e) => {
              endHold();
              setScope(e.target.value);
            }}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name} ({p.key})
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="btn btn--subtle" onClick={load} disabled={loading}>
          <RefreshIcon />
          {loading ? 'Refreshing' : 'Refresh'}
        </button>
        {queue && queue.length > 0 && <span className="runbar__meta">{queueWords(queue.length, more)}</span>}
      </div>

      <ErrorBanner error={error} onRetry={load} what="The review queue" />
      {loading && !queue && <LoadingBlock label="Loading the review queue" />}

      {queue && sorted.length === 0 && !leaving && (
        <EmptyState title="Nothing needs review.">
          <p>
            When Ghostline can't be sure a fix is real, because of an odd angle, glare or a photo without a capture time, it sends the work item here
            instead of guessing. Your decision settles the verdict and tunes Ghostline for next time.
          </p>
        </EmptyState>
      )}

      {listed.length > 0 && (
        <div className="review">
          <ul className="review__list" aria-label="Waiting for review">
            {listed.map((item) => {
              const signed = leaving?.item.issueKey === item.issueKey ? leaving : null;
              const on = !leaving && selected?.issueKey === item.issueKey;
              return (
                <li
                  key={item.issueKey}
                  className={signed ? `review-sign__item${signed.reduced ? ' is-still' : ''}` : undefined}
                  aria-hidden={signed ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className={`queue-row ${on ? 'is-on' : ''} ${signed ? `review-sign__row review-sign__row--${signed.sign.state}` : ''}`}
                    aria-current={on ? 'true' : undefined}
                    tabIndex={signed ? -1 : undefined}
                    onClick={() => {
                      if (signed) return;
                      if (leaving) endHold();
                      setSelectedKey(item.issueKey);
                    }}
                  >
                    <Thumb attachmentId={item.afterId} alt="" className="queue-row__thumb">
                      {/* Corner brackets, not a cloud: at 88px a cloud covers the photo the reviewer is here to judge. */}
                      <Marks kind="brackets" tone="uncertain" inset={{ t: 0.16, r: 0.16, b: 0.16, l: 0.16 }} />
                    </Thumb>
                    <span className="queue-row__text">
                      <span className="queue-row__key">
                        {item.issueKey}
                        {!scope && projectNames.get(item.projectKey) && <span className="muted">, {projectNames.get(item.projectKey)}</span>}
                      </span>
                      <span className="queue-row__why">{whyLine(item)}</span>
                      {signed ? (
                        <span className="queue-row__cert review-sign__cert">
                          <VerdictGlyph verdict={signed.sign.state} size={12} />
                          {signed.sign.rowWord}
                        </span>
                      ) : (
                        <span className="queue-row__cert">{certaintyWord(item.confidence) || 'Not rated'}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {shown && (
            <ReviewDetail
              key={shown.issueKey}
              item={shown}
              busy={!!leaving || pending.has(shown.issueKey)}
              signed={leaving ? leaving.sign : null}
              stillSign={!!leaving?.reduced}
              onDecide={decide}
              note={leaving ? leaving.note || '' : notes[shown.issueKey] || ''}
              onNoteChange={setNote}
              stageRef={stageRef}
              actionsRef={actions}
              projectLabel={projectNames.get(shown.projectKey) || shown.projectKey}
            />
          )}
        </div>
      )}
    </div>
  );
}

const byCertainty = (a, b) => (a.confidence ?? 0) - (b.confidence ?? 0);

/**
 * The countersignature: the compact review stamp (Blueline v2 2.3) with the double rule and the sign line, seated
 * over the top-right corner of the compare plate for the hold. Visual only; the toast announces the decision.
 */
function CountersignStamp({ sign, still }) {
  return (
    <div className={`review-sign stamp stamp--${sign.state}${still ? ' is-still' : ''}`} aria-hidden="true">
      <span className="review-sign__head">
        <VerdictGlyph verdict={sign.state} size={20} />
        <span className="stamp__word">{sign.word}</span>
      </span>
      <span className="review-sign__line">{sign.sign}</span>
    </div>
  );
}

/** One line on why it is here: a soft photo check if there is one, else the model's first reason. */
function whyLine(item) {
  const soft = item.flags.find((f) => !f.hard);
  if (soft) return `${flagWords(soft).label}.`;
  return item.reasons[0] || item.summary || 'Unsure if fixed.';
}

/**
 * Marks for the review compare: the reported problem in blueline brackets on the before photo, and the area in
 * question as an ochre revision cloud on the after photo (the remaining defect if one was found, else the matched area).
 */
function reviewRegions(item) {
  const label = item.defectLabel ? item.defectLabel.charAt(0).toUpperCase() + item.defectLabel.slice(1) : null;
  const shortTag = (t) => (t && t.split(' ').length <= 4 ? t : null);
  const before = item.defectBox ? [{ box: item.defectBox, size: item.beforeSize, kind: 'brackets', tone: 'ghost', tag: shortTag(label) }] : [];
  const afterBox = item.remainingDefectBox || item.afterRegionBox;
  const after = afterBox ? [{ box: afterBox, size: item.afterSize, kind: 'cloud', tone: 'uncertain', tag: item.remainingDefectBox ? 'Still there?' : 'Fixed?' }] : [];
  return before.length || after.length ? { before, after } : null;
}

function ReviewDetail({ item, busy, signed = null, stillSign = false, onDecide, note, onNoteChange, stageRef, actionsRef, projectLabel }) {
  const [confirmReject, setConfirmReject] = useState(false);
  const approve = () => !busy && onDecide(item, 'approve', note.trim());
  const reject = () => {
    if (busy) return;
    if (note.trim() || confirmReject) onDecide(item, 'reject', note.trim());
    else setConfirmReject(true);
  };
  useEffect(() => {
    actionsRef.current = { approve, reject };
  });
  useEffect(
    () => () => {
      actionsRef.current = {};
    },
    [actionsRef],
  );

  const [why, ...more] = item.reasons;

  return (
    <article className="review__detail" aria-labelledby={`review-title-${item.issueKey}`}>
      <header className="review__head">
        <div className="review__title">
          <VerdictPill verdict="uncertain" />
          <IssueKey issueKey={item.issueKey} />
        </div>
        <h2 id={`review-title-${item.issueKey}`} className="review__summary">
          {item.summary || 'Untitled work item'}
        </h2>
      </header>

      <div className="review-plate">
        <ImagePair beforeId={item.beforeId} afterId={item.afterId} verdict="uncertain" stageRef={stageRef} regions={reviewRegions(item)} />
        {signed && <CountersignStamp sign={signed} still={stillSign} />}
      </div>

      <dl className="punch">
        <div className="punch__row">
          <dt>Why it's here</dt>
          <dd>{why || 'Ghostline could not tell whether the problem is gone.'}</dd>
        </div>
        {more.length > 0 && (
          <div className="punch__row">
            <dt>Also seen</dt>
            <dd>
              <ul className="punch__list">
                {more.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {CHECKS.map(([field, label]) => {
          const answer = ANSWER_WORDS[item[field]] || NOT_CHECKED;
          // No repair comment: the claim check never ran (its stored 'uncertain' is a placeholder), so there is no row, as in the panel.
          if (field === 'claimSupported' && !item.resolutionComment) return null;
          return (
            <div className="punch__row" key={field}>
              <dt>{label}</dt>
              <dd>
                <span className={`answer answer--${answer.tone}`}>
                  <VerdictGlyph verdict={answer.tone} />
                  {answer.word}
                </span>
                {field === 'claimSupported' && item.resolutionComment ? (
                  <span className="answer__quote">&ldquo;{item.resolutionComment}&rdquo;</span>
                ) : null}
              </dd>
            </div>
          );
        })}
        <div className="punch__row">
          <dt>Certainty</dt>
          <dd>
            <ConfidenceMeter value={item.confidence} />
          </dd>
        </div>
        {item.defectLabel && (
          <div className="punch__row">
            <dt>Reported problem</dt>
            <dd>{item.defectLabel.charAt(0).toUpperCase() + item.defectLabel.slice(1)}</dd>
          </div>
        )}
        <div className="punch__row">
          <dt>Photo checks</dt>
          <dd>
            {item.flags.length ? (
              <ul className="punch__checks">
                {item.flags.map((f, i) => (
                  <li key={`${f.code}-${i}`}>
                    <FlagChip flag={f} />
                    <span>
                      {flagSentence(f)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="punch__ok">
                <VerdictGlyph verdict="pass" />
                Passed
              </span>
            )}
          </dd>
        </div>
      </dl>

      <div className="decision">
        <p className="decision__lead">Your decision is used to tune Ghostline for {projectLabel}.</p>
        <label className="decision__note">
          <span>Note (optional)</span>
          <textarea
            rows={2}
            value={note}
            readOnly={!!signed}
            onChange={(e) => {
              onNoteChange(item.issueKey, e.target.value);
              if (confirmReject) setConfirmReject(false);
            }}
            placeholder="What did you check? For example: valve replaced, drip tray dry, the angle is just different."
            maxLength={1000}
          />
        </label>
        <div className="decision__actions">
          <button type="button" className="btn btn--decide btn--approve" disabled={busy} onClick={approve} aria-keyshortcuts="A">
            <VerdictGlyph verdict="pass" />
            Approve fix
          </button>
          <button type="button" className="btn btn--decide btn--reject" disabled={busy} onClick={reject} aria-keyshortcuts="R">
            <VerdictGlyph verdict="fail" />
            {confirmReject ? 'Reject without a note' : 'Reject fix'}
          </button>
          {confirmReject && (
            <button type="button" className="btn btn--subtle" disabled={busy} onClick={() => setConfirmReject(false)}>
              Cancel
            </button>
          )}
        </div>
        {confirmReject && <p className="decision__hint">A short note tells the technician what is still wrong. Add one, or reject without it.</p>}
        <p className="decision__keys">
          Shortcuts: <kbd>A</kbd> approve, <kbd>R</kbd> reject, <kbd>J</kbd> and <kbd>K</kbd> next and previous, arrow keys move the wipe.
        </p>
      </div>
    </article>
  );
}
