import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { flagExplain, normalizeItem } from '../lib/report.js';
import { ImagePair } from './ImagePair.jsx';
import { ConfidenceMeter, EmptyState, ErrorBanner, FlagChip, IssueKey, LoadingBlock, VerdictPill } from './ui.jsx';

/**
 * Human review queue: every verification the model was not sure about (ghostlineStatus = uncertain).
 * Approve / Reject writes an override, logs the decision for calibration and comments on the work item.
 */
export function ReviewTab({ projectKey, projects, ready = true, toast, onCountChange }) {
  const [scope, setScope] = useState(projectKey || '');
  const reqRef = useRef(0);
  const [queue, setQueue] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(() => new Set());
  const [notes, setNotes] = useState({}); // issueKey -> draft note (survives an optimistic remove + restore)
  const setNote = useCallback((key, v) => setNotes((n) => ({ ...n, [key]: v })), []);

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

  const decide = async (item, decision, note) => {
    // optimistic: remove the card right away, put it back if the resolver fails
    const index = queue.findIndex((q) => q.issueKey === item.issueKey);
    setQueue((q) => q.filter((x) => x.issueKey !== item.issueKey));
    setPending((p) => new Set(p).add(item.issueKey));
    try {
      const res = await api.submitReview(item.issueKey, decision, note);
      if (res && res.ok === false) throw new Error('The review was not saved.');
      setNotes((n) => {
        const { [item.issueKey]: _drop, ...rest } = n;
        return rest;
      });
      toast(
        'success',
        decision === 'approve'
          ? `${item.issueKey} approved: marked verified, the Done gate will let it through.`
          : `${item.issueKey} rejected: marked not fixed and the assignee was told why.`,
      );
    } catch (e) {
      setQueue((q) => {
        if (q.some((x) => x.issueKey === item.issueKey)) return q;
        const copy = [...q];
        copy.splice(Math.min(Math.max(index, 0), copy.length), 0, item);
        return copy;
      });
      toast('error', `${item.issueKey}: ${e.message || 'could not save the review'}`);
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(item.issueKey);
        return n;
      });
    }
  };

  const sorted = useMemo(() => (queue ? [...queue].sort((a, b) => (a.confidence ?? 0) - (b.confidence ?? 0)) : []), [queue]);

  return (
    <>
      <div className="runbar">
        <div className="runbar__field">
          <label className="runbar__label" htmlFor="review-scope">
            Queue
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
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
        {queue && <span className="muted small">{queue.length === 1 ? '1 item waiting' : `${queue.length} items waiting`} · least confident first</span>}
      </div>

      <ErrorBanner error={error} onRetry={load} />
      {loading && !queue && <LoadingBlock label="Loading the review queue…" />}

      {queue && sorted.length === 0 && (
        <EmptyState title="Review queue is clear" illustration="check">
          <p>
            When Ghostline can’t be sure a fix is real (an odd angle, a partly hidden defect, a photo without camera data) it sends the work item here
            instead of guessing. Your decision unblocks the Done transition and teaches Ghostline for next time.
          </p>
        </EmptyState>
      )}

      <div className="review-list">
        {sorted.map((item) => (
          <ReviewCard
            key={item.issueKey}
            item={item}
            busy={pending.has(item.issueKey)}
            onDecide={decide}
            showProject={!scope}
            note={notes[item.issueKey] || ''}
            onNoteChange={setNote}
          />
        ))}
      </div>
    </>
  );
}

function ReviewCard({ item, busy, onDecide, showProject, note, onNoteChange }) {
  const [confirmReject, setConfirmReject] = useState(false);

  return (
    <article className="review card">
      <header className="review__head">
        <div className="review__title">
          <IssueKey issueKey={item.issueKey} />
          {showProject && <span className="tag">{item.projectKey}</span>}
          <VerdictPill verdict="uncertain" size="sm" />
          <ConfidenceMeter value={item.confidence} />
        </div>
        <h3 className="review__summary">{item.summary || 'Untitled work item'}</h3>
        {item.defectLabel && (
          <p className="muted small">
            Reported defect: <strong>{item.defectLabel}</strong>
          </p>
        )}
      </header>

      <div className="review__body">
        <ImagePair beforeId={item.beforeId} afterId={item.afterId} compact />
        <div className="review__side">
          <h4>What the model saw</h4>
          {item.reasons.length ? (
            <ul className="reasons reasons--tight">
              {item.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          ) : (
            <p className="muted small">No reasons recorded.</p>
          )}
          {item.flags.length > 0 && (
            <>
              <h4>Forensic flags</h4>
              <div className="flags">
                {item.flags.map((f, i) => (
                  <FlagChip key={`${f.code}-${i}`} flag={f} />
                ))}
              </div>
              <p className="muted small">{item.flags.map(flagExplain).filter(Boolean).join(' ')}</p>
            </>
          )}
          <label className="note">
            <span>Reviewer note</span>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => onNoteChange(item.issueKey, e.target.value)}
              placeholder="What did you check? e.g. “Valve replaced, drip tray dry; angle is just different.”"
              maxLength={1000}
            />
            <span className="muted small">Saved with the decision and used as an example the next time the model sees a similar defect.</span>
          </label>
          <div className="review__actions">
            <button type="button" className="btn btn--success" disabled={busy} onClick={() => onDecide(item, 'approve', note.trim())}>
              Approve fix
            </button>
            {confirmReject ? (
              <>
                <button type="button" className="btn btn--danger" disabled={busy} onClick={() => onDecide(item, 'reject', note.trim())}>
                  Confirm reject
                </button>
                <button type="button" className="btn btn--subtle" onClick={() => setConfirmReject(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn--danger-subtle"
                disabled={busy}
                onClick={() => (note.trim() ? onDecide(item, 'reject', note.trim()) : setConfirmReject(true))}
                title={note.trim() ? undefined : 'Rejecting without a note: you will be asked to confirm'}
              >
                Reject fix
              </button>
            )}
          </div>
          {confirmReject && !note.trim() && <p className="muted small">Tip: a short note tells the technician what is still wrong.</p>}
        </div>
      </div>
    </article>
  );
}
