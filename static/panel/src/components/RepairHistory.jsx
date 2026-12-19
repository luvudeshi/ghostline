import { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { TargetIcon } from './Icons.jsx';
import { Button } from './ui.jsx';
import { formatDay } from './format.js';
import { claimOf, hasHistory, headline, heldText, hiddenText, historyKey, rootCauseView, showsLedger, visitNumber, visitsOf } from '../lib/repairHistory.js';

function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => {});
}

// One lookup per set of earlier work items, shared by the baseline view and the verdict card (the same
// cache rule as the strip in RecurrenceNote.jsx). Opening a root-cause work item replaces the answer.
const lookups = new Map();
const answers = new Map();
function lookupHistory(key) {
  if (!lookups.has(key)) {
    const p = api.getRepairHistory();
    p.then(
      (res) => answers.set(key, res || null),
      () => lookups.delete(key),
    );
    lookups.set(key, p);
  }
  return lookups.get(key);
}

/** `{ pending, history }`, and `replace(next)` to swap in a fresh answer. `history` is null on any error. */
function useHistory(key) {
  const [got, setGot] = useState(() => (answers.has(key) ? { key, history: answers.get(key) } : null));
  useEffect(() => {
    if (!key) return undefined;
    if (answers.has(key)) {
      setGot({ key, history: answers.get(key) });
      return undefined;
    }
    let alive = true;
    lookupHistory(key).then(
      (res) => alive && setGot({ key, history: res || null }),
      () => alive && setGot({ key, history: null }),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  const done = Boolean(got) && got.key === key;
  const replace = (history) => {
    answers.set(key, history);
    setGot({ key, history });
  };
  return { pending: Boolean(key) && !done, history: done ? got.history : null, replace };
}

function KeyLink({ issueKey }) {
  return (
    <button type="button" className="gl-link" onClick={() => openIssue(issueKey)}>
      {issueKey}
    </button>
  );
}

/** One earlier visit: its number, key, when it was closed and by whom, the technician's words, how long it held. */
function VisitRow({ visit, index }) {
  const closedOn = formatDay(visit.resolvedAt);
  const claim = claimOf(visit);
  const held = heldText(visit.heldDays);
  return (
    <li className="gl-history-row">
      <span className="gl-history-num" aria-hidden="true">
        {index}
      </span>
      <div className="gl-history-body">
        <p className="gl-history-what">
          <KeyLink issueKey={visit.issueKey} />, closed as fixed{closedOn ? ` ${closedOn}` : ''}
          {visit.assignee ? `, ${visit.assignee}` : ''}
        </p>
        {claim ? <p className="gl-quote">&ldquo;{claim}&rdquo;</p> : <p className="gl-caption">No comment was left on the repair.</p>}
      </div>
      {held ? <span className="gl-history-held">{held}</span> : null}
    </li>
  );
}

/** The row for this work item, last in the ledger. */
function CurrentRow({ history, index }) {
  const reportedOn = formatDay(history?.current?.reportedAt);
  return (
    <li className="gl-history-row is-current">
      <span className="gl-history-num" aria-hidden="true">
        {index}
      </span>
      <div className="gl-history-body">
        <p className="gl-history-what">
          <strong>This work item</strong>
          {reportedOn ? `, reported ${reportedOn}` : ''}
        </p>
      </div>
    </li>
  );
}

const WARNING_TEXT = {
  links: 'Jira did not link it to every earlier work item. Add the missing links on the new work item.',
  labels: "Jira did not label it, so the Done gate will ask it for photos. Add the label ghostline-exempt to the new work item.",
};

/**
 * The root-cause row: a link to the work item that tracks the cause, or the button that opens one
 * (one work item, linked to this one and to every earlier visit, exempt from the photo check).
 */
function RootCause({ history, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const view = rootCauseView(history);
  if (!view) return null;

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.openRootCause();
      setWarnings(Array.isArray(res?.warnings) ? res.warnings.filter((w) => WARNING_TEXT[w]) : []);
      const optimistic = {
        ...history,
        canEscalate: false,
        rootCause: res?.hidden || !res?.issueKey ? { hidden: true } : { issueKey: res.issueKey, summary: null, statusName: null, done: false },
      };
      // Read it back for the new work item's status; the answer we already have is enough if that fails.
      let fresh = null;
      try {
        fresh = await api.getRepairHistory();
      } catch {
        fresh = null;
      }
      onChange(fresh?.rootCause ? fresh : optimistic);
    } catch (err) {
      setError(err?.message || 'Could not open the root-cause work item.');
    } finally {
      setBusy(false);
    }
  }

  if (view.kind === 'offer') {
    const visits = visitNumber(history);
    return (
      <div className="gl-history-action">
        <Button onClick={open} loading={busy} icon={<TargetIcon />}>
          Open a root-cause work item
        </Button>
        <p className="gl-caption">
          One work item for the cause, linked to {visits === 2 ? 'both visits' : `all ${visits} visits`}. It needs no photo check.
        </p>
        {error ? (
          <p className="gl-history-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="gl-history-tracked">
      <div className="gl-note">
        <span className="gl-note-icon">
          <TargetIcon />
        </span>
        {view.kind === 'tracked' ? (
          <p>
            <strong>Root cause</strong> {view.done ? 'was tracked on' : 'is tracked on'} <KeyLink issueKey={view.issueKey} />
            {view.statusName ? `, ${view.statusName}` : ''}.
          </p>
        ) : (
          <p>
            <strong>Root cause</strong> is tracked on a linked work item you can&rsquo;t see.
          </p>
        )}
      </div>
      {warnings.map((w) => (
        <p key={w} className="gl-caption gl-history-warning">
          {WARNING_TEXT[w]}
        </p>
      ))}
    </div>
  );
}

/**
 * Repair history, under the "Came back" strip: every earlier visit to this spot (the chain behind
 * `state.recurrenceOf`), in the technicians' own words, with how long each repair held; then the root-cause
 * work item, or the button that opens one. Draws nothing while it loads, on an error, or with nothing to say.
 */
export function RepairHistory({ items }) {
  const key = historyKey(items);
  const { pending, history, replace } = useHistory(key);
  if (!key || pending || !hasHistory(history)) return null;
  const visits = visitsOf(history);
  const ledger = showsLedger(history);
  const hidden = hiddenText(history);
  const only = !ledger && visits.length === 1 ? visits[0] : null;
  const onlyClaim = only ? claimOf(only) : null;
  return (
    <section className="gl-history" aria-label="Repair history of this spot">
      {ledger ? (
        <>
          <p className="gl-history-head">
            <span className="gl-detail-label">Repair history</span>
            <strong>{headline(history)}</strong>
          </p>
          <ol className="gl-history-list">
            {visits.map((v, i) => (
              <VisitRow key={v.issueKey} visit={v} index={i + 1} />
            ))}
            <CurrentRow history={history} index={visits.length + 1} />
          </ol>
        </>
      ) : null}
      {onlyClaim ? (
        <p className="gl-history-last">
          <span className="gl-detail-label">What the technician wrote on {only.issueKey}</span>
          <span className="gl-quote">&ldquo;{onlyClaim}&rdquo;</span>
        </p>
      ) : null}
      {hidden ? <p className="gl-caption">{hidden}</p> : null}
      <RootCause history={history} onChange={replace} />
    </section>
  );
}
