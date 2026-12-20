import { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { formatDay } from './format.js';
import { RootCause } from './RootCause.jsx';
import { claimOf, hasHistory, headline, heldSummary, heldText, hiddenText, historyKey, loadingShape, showsLedger, visitsOf } from '../lib/repairHistory.js';

function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => {});
}

// One lookup per set of earlier work items, shared by the baseline view and the verdict card (the same
// cache rule as the strip in RecurrenceNote.jsx): failures are not kept, answers are.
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

/** `{ pending, history }`. `history` is null on any error; `pending` is true until the lookup has answered. */
export function useHistory(key) {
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
  return { pending: Boolean(key) && !done, history: done ? got.history : null };
}

function KeyLink({ issueKey }) {
  return (
    <button type="button" className="gl-link" onClick={() => openIssue(issueKey)}>
      {issueKey}
    </button>
  );
}

/** The technician's words, or that there were none. Never an empty line: the row keeps its height. */
function Claim({ visit }) {
  const claim = claimOf(visit);
  return claim ? <p className="gl-quote">&ldquo;{claim}&rdquo;</p> : <p className="gl-caption">No comment was left on the repair.</p>;
}

/** One earlier visit: its number, key, when it was closed and by whom, the technician's words, how long it held. */
function VisitRow({ visit, index }) {
  const closedOn = formatDay(visit.resolvedAt);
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
        <Claim visit={visit} />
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

/**
 * The section's room while the history is looked up, so nothing below it jumps when it arrives (the rule
 * the strip above follows). Drawn from what the panel already knows: the keys this work item repeats.
 * Same markup and line heights as the real rows, with blank lines where the words will go.
 */
function HistoryLoading({ shape }) {
  const blank = '\u00a0';
  if (!shape.ledger) {
    return (
      <section className="gl-history is-loading" aria-label="Repair history of this spot" aria-busy="true">
        <div className="gl-history-last">
          <span className="gl-detail-label">What the technician wrote on {shape.issueKey}</span>
          <p className="gl-quote gl-history-wait">Looking it up</p>
        </div>
      </section>
    );
  }
  return (
    <section className="gl-history is-loading" aria-label="Repair history of this spot" aria-busy="true">
      <p className="gl-history-head">
        <span className="gl-detail-label">Repair history</span>
        <strong className="gl-history-wait">Looking up the earlier repairs</strong>
      </p>
      <ol className="gl-history-list" aria-hidden="true">
        {Array.from({ length: shape.rows }, (_, i) => (
          <li key={i} className="gl-history-row">
            <span className="gl-history-num">{i + 1}</span>
            <div className="gl-history-body">
              <p className="gl-history-what">{blank}</p>
              {i < shape.rows - 1 ? <p className="gl-quote">{blank}</p> : null}
            </div>
            {/* The line "Held 6 days" moves under the words on a phone: its room is kept there too. */}
            {i < shape.rows - 1 ? <span className="gl-history-held">{blank}</span> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Repair history, under the "Came back" strip: every earlier visit to this spot (the chain behind
 * `state.recurrenceOf`), in the technicians' own words, with how long each repair held. Read-only.
 * It keeps its room while it loads, and goes away only on an error or when there is nothing this user
 * may see. Under it, the root-cause work item (components/RootCause.jsx).
 */
export function RepairHistory({ items }) {
  const key = historyKey(items);
  const { pending, history } = useHistory(key);
  if (!key) return null;
  if (pending) {
    const shape = loadingShape(items);
    return shape ? (
      <>
        <HistoryLoading shape={shape} />
        <RootCause historyKey={key} history={null} historyPending />
      </>
    ) : null;
  }
  if (!hasHistory(history)) return null;
  const visits = visitsOf(history);
  const hidden = hiddenText(history);
  const only = !showsLedger(history) && visits.length === 1 ? visits[0] : null;
  return (
    <>
    <section className="gl-history" aria-label="Repair history of this spot">
      {showsLedger(history) ? (
        <>
          <p className="gl-history-head">
            <span className="gl-detail-label">Repair history</span>
            {/* The visit count leads the "Came back" note above (RecurrenceNote.jsx); here, how long each held. */}
            <strong>{heldSummary(history) || headline(history)}</strong>
          </p>
          <ol className="gl-history-list">
            {visits.map((v, i) => (
              <VisitRow key={v.issueKey} visit={v} index={i + 1} />
            ))}
            <CurrentRow history={history} index={visits.length + 1} />
          </ol>
        </>
      ) : null}
      {only ? (
        <div className="gl-history-last">
          <span className="gl-detail-label">What the technician wrote on {only.issueKey}</span>
          <Claim visit={only} />
        </div>
      ) : null}
      {hidden ? <p className="gl-caption">{hidden}</p> : null}
    </section>
    {/* Where the cause is tracked, or the offer to open one work item for it (asked before it is created). */}
    <RootCause historyKey={key} history={history} />
    </>
  );
}
