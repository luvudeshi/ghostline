import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { normalizeItem } from '../lib/report.js';
import { ImagePair, Thumb } from './ImagePair.jsx';
import { Marks } from './Marks.jsx';
import { ConfidenceMeter, EmptyState, ErrorBanner, FlagChip, IssueKey, LoadingBlock, VerdictPill } from './ui.jsx';
import { RefreshIcon, VerdictGlyph } from './Icons.jsx';
import { certaintyWord, cleanDetail, flagWords } from './copy.js';

/**
 * Review queue: every verification Ghostline was not sure about (ghostlineStatus = uncertain).
 * A list on the left, the wipe compare and the decision on the right. Approve and Reject carry equal weight,
 * because the decision tunes Ghostline and the UI must not steer it.
 * Shortcuts: A approve, R reject, J/K next/previous, arrow keys move the wipe.
 */
/** The verification questions, in the order the model answers them. */
const CHECKS = [
  ['samePlace', 'Same place and asset as the before photo?'],
  ['defectResolved', 'Is the reported problem gone?'],
  ['claimSupported', 'Does the photo back up the technician’s comment?'],
];
const ANSWER_WORDS = {
  yes: { word: 'Yes', tone: 'pass' },
  no: { word: 'No', tone: 'fail' },
  uncertain: { word: 'Unclear', tone: 'uncertain' },
};

export function ReviewTab({ projectKey, projects, ready = true, toast, onCountChange }) {
  const [scope, setScope] = useState(projectKey || '');
  const reqRef = useRef(0);
  const [queue, setQueue] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(() => new Set());
  const [notes, setNotes] = useState({}); // issueKey -> draft note (survives an optimistic remove + restore)
  const [selectedKey, setSelectedKey] = useState(null);
  const setNote = useCallback((key, v) => setNotes((n) => ({ ...n, [key]: v })), []);
  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const focusStageNext = useRef(false);

  useEffect(() => {
    if (projectKey) setScope(projectKey);
  }, [projectKey]);

  const load = useCallback(async () => {
    if (!ready) return;
    const req = ++reqRef.current;
    setLoading(true);
    try {
      const rows = await api.listReviewQueue(scope || undefined);
      if (req !== reqRef.current) return; // a newer scope was requested meanwhile
      setQueue(
        rows.map((r) => ({
          ...normalizeItem(r),
          projectKey: r.projectKey || String(r.issueKey || '').split('-')[0],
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

  useEffect(() => {
    if (queue) onCountChange?.(queue.length);
  }, [queue, onCountChange]);

  const sorted = useMemo(() => (queue ? [...queue].sort((a, b) => (a.confidence ?? 0) - (b.confidence ?? 0)) : []), [queue]);
  const selected = sorted.find((q) => q.issueKey === selectedKey) || sorted[0] || null;
  const selectedIndex = selected ? sorted.indexOf(selected) : -1;

  const decide = async (item, decision, note) => {
    // optimistic: remove the row right away, put it back if the resolver fails
    const index = queue.findIndex((q) => q.issueKey === item.issueKey);
    const sortedIdx = sorted.findIndex((q) => q.issueKey === item.issueKey);
    const next = sorted[sortedIdx + 1] || sorted[sortedIdx - 1] || null;
    setQueue((q) => q.filter((x) => x.issueKey !== item.issueKey));
    setSelectedKey(next?.issueKey || null);
    focusStageNext.current = true;
    setPending((p) => new Set(p).add(item.issueKey));
    try {
      const res = await api.submitReview(item.issueKey, decision, note);
      if (res && res.ok === false) throw new Error('The decision was not saved.');
      setNotes((n) => {
        const { [item.issueKey]: _drop, ...rest } = n;
        return rest;
      });
      toast(
        'success',
        decision === 'approve' ? `Fix approved. ${item.issueKey} can now move to Done.` : `Fix rejected. ${item.issueKey} stays blocked.`,
      );
    } catch (e) {
      setQueue((q) => {
        if (q.some((x) => x.issueKey === item.issueKey)) return q;
        const copy = [...q];
        copy.splice(Math.min(Math.max(index, 0), copy.length), 0, item);
        return copy;
      });
      setSelectedKey(item.issueKey);
      toast('error', `${item.issueKey}: ${e.message || 'the decision was not saved'}`);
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
  }, [selected?.issueKey]);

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
      if (k === 'j' || k === 'k') {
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
  }, [sorted, selectedIndex]);

  return (
    <div ref={rootRef} className="review-root">
      <div className="runbar">
        <div className="runbar__field">
          <label className="runbar__label" htmlFor="review-scope">
            Show
          </label>
          <select id="review-scope" className="select" value={scope} onChange={(e) => setScope(e.target.value)}>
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
        {queue && queue.length > 0 && <span className="runbar__meta">{queue.length === 1 ? '1 work item is waiting.' : `${queue.length} work items are waiting, least certain first.`}</span>}
      </div>

      <ErrorBanner error={error} onRetry={load} />
      {loading && !queue && <LoadingBlock label="Loading the review queue" />}

      {queue && sorted.length === 0 && (
        <EmptyState title="Nothing needs review.">
          <p>
            When Ghostline can't be sure a fix is real, because of an odd angle, glare or a photo without a capture time, it sends the work item here
            instead of guessing. Your decision unblocks Done and tunes Ghostline for next time.
          </p>
        </EmptyState>
      )}

      {sorted.length > 0 && (
        <div className="review">
          <ul className="review__list" aria-label="Waiting for review">
            {sorted.map((item) => {
              const on = selected?.issueKey === item.issueKey;
              return (
                <li key={item.issueKey}>
                  <button type="button" className={`queue-row ${on ? 'is-on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => setSelectedKey(item.issueKey)}>
                    <Thumb attachmentId={item.afterId} alt="" className="queue-row__thumb">
                      <Marks kind="cloud" tone="uncertain" scallop={10} inset={{ t: 0.22, r: 0.22, b: 0.22, l: 0.22 }} />
                    </Thumb>
                    <span className="queue-row__text">
                      <span className="queue-row__key">
                        {item.issueKey}
                        {!scope && <span className="muted">, {item.projectKey}</span>}
                      </span>
                      <span className="queue-row__why">{whyLine(item)}</span>
                      <span className="queue-row__cert">{certaintyWord(item.confidence) || 'Not rated'}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {selected && (
            <ReviewDetail
              key={selected.issueKey}
              item={selected}
              busy={pending.has(selected.issueKey)}
              onDecide={decide}
              note={notes[selected.issueKey] || ''}
              onNoteChange={setNote}
              stageRef={stageRef}
              actionsRef={actions}
              projectLabel={selected.projectKey}
            />
          )}
        </div>
      )}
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

function ReviewDetail({ item, busy, onDecide, note, onNoteChange, stageRef, actionsRef, projectLabel }) {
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

      <ImagePair beforeId={item.beforeId} afterId={item.afterId} verdict="uncertain" stageRef={stageRef} regions={reviewRegions(item)} />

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
        <div className="punch__row">
          <dt>The three checks</dt>
          <dd>
            <ul className="punch__checks">
              {CHECKS.map(([field, question]) => {
                const answer = ANSWER_WORDS[item[field]] || ANSWER_WORDS.uncertain;
                if (field === 'claimSupported' && !item.resolutionComment && item[field] !== 'yes' && item[field] !== 'no') return null;
                return (
                  <li key={field}>
                    <span className={`answer answer--${answer.tone}`}>
                      <VerdictGlyph verdict={answer.tone} />
                      {answer.word}
                    </span>
                    <span>{question}</span>
                  </li>
                );
              })}
            </ul>
          </dd>
        </div>
        <div className="punch__row">
          <dt>Fixed?</dt>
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
                      {flagWords(f).sentence} {cleanDetail(f.detail)}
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
            <button type="button" className="btn btn--subtle" onClick={() => setConfirmReject(false)}>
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
