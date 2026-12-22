import { useEffect, useRef, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { TargetIcon } from './Icons.jsx';
import { Button } from './ui.jsx';
import { afterCreate, confirmText, rootCauseView, warningsOf, WARNING_TEXT } from '../lib/rootCause.js';

function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => {});
}

// One lookup per set of earlier work items (the cache rule of RepairHistory.jsx). Creating the work
// item replaces the answer, so the verdict card shows it as tracked without asking again.
const lookups = new Map();
const answers = new Map();
function lookupRootCause(key) {
  if (!lookups.has(key)) {
    const p = api.getRootCause();
    p.then(
      (res) => answers.set(key, res || null),
      () => lookups.delete(key),
    );
    lookups.set(key, p);
  }
  return lookups.get(key);
}

/** `{ pending, answer, replace }`. `answer` is null on any error. */
function useRootCause(key) {
  const [got, setGot] = useState(() => (answers.has(key) ? { key, answer: answers.get(key) } : null));
  useEffect(() => {
    if (!key) return undefined;
    if (answers.has(key)) {
      setGot({ key, answer: answers.get(key) });
      return undefined;
    }
    let alive = true;
    lookupRootCause(key).then(
      (res) => alive && setGot({ key, answer: res || null }),
      () => alive && setGot({ key, answer: null }),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  const done = Boolean(got) && got.key === key;
  const replace = (answer) => {
    answers.set(key, answer);
    setGot({ key, answer });
  };
  return { pending: Boolean(key) && !done, answer: done ? got.answer : null, replace };
}

/**
 * Where the cause is tracked: a link to the work item, or that one exists this user can't open. With
 * `focus` (right after it was created) the keyboard lands on it, since the button that was pressed is gone.
 */
function Tracked({ view, warnings, focus = false }) {
  const landing = useRef(null);
  useEffect(() => {
    if (focus) landing.current?.focus();
  }, [focus]);
  return (
    <>
      <div className="gl-note">
        <span className="gl-note-icon">
          <TargetIcon />
        </span>
        {view.kind === 'tracked' ? (
          <p>
            <strong>Root cause</strong> {view.done ? 'was tracked on' : 'is tracked on'}{' '}
            <button ref={landing} type="button" className="gl-link" onClick={() => openIssue(view.issueKey)}>
              {view.issueKey}
            </button>
            {view.statusName ? `, ${view.statusName}` : ''}.
          </p>
        ) : (
          <p ref={landing} tabIndex={-1}>
            <strong>Root cause</strong> is tracked on a linked work item you can&rsquo;t see.
          </p>
        )}
      </div>
      {warnings.map((w) => (
        <p key={w} className="gl-caption gl-rootcause-warning">
          {WARNING_TEXT[w]}
        </p>
      ))}
    </>
  );
}

/**
 * The offer, in two steps so nothing is written to Jira on one stray click: the button, then a question
 * that says where the work item goes and what it is linked to, with Create and Cancel.
 */
function Offer({ history, onCreated }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const confirmRef = useRef(null);
  const offerRef = useRef(null);
  const asked = useRef(false);
  // Keyboard and screen reader users land on the next control when the step changes.
  useEffect(() => {
    if (asking) confirmRef.current?.focus();
    else if (asked.current) offerRef.current?.focus();
  }, [asking]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.openRootCause());
    } catch (err) {
      // Jira's refusal in words (no permission, a required field): the offer stays, to try again.
      setError(err?.message || 'Couldn’t open the root-cause work item.');
      setBusy(false);
      setAsking(false);
    }
  }

  if (asking) {
    const { question, detail } = confirmText(history);
    return (
      <div className="gl-rootcause-confirm" role="group" aria-label={question}>
        <p>
          <strong>{question}</strong> {detail}
        </p>
        <div className="gl-rootcause-buttons">
          <Button ref={confirmRef} onClick={create} loading={busy} icon={<TargetIcon />}>
            Create work item
          </Button>
          <Button appearance="subtle" onClick={() => setAsking(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="gl-rootcause-action">
      <Button
        ref={offerRef}
        onClick={() => {
          asked.current = true;
          setError(null);
          setAsking(true);
        }}
        icon={<TargetIcon />}
      >
        Open a root-cause work item
      </Button>
      {error ? (
        <p className="gl-caption gl-rootcause-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="gl-caption">One work item for the cause, linked to these repairs. A project admin or Jira admin who creates it exempts it from the photo check; for anyone else, an admin must add the ghostline-exempt label.</p>
      )}
    </div>
  );
}

/**
 * Under the repair history: where the cause of a repeat failure is tracked, the offer to open one work
 * item for it, or one line that none is linked (for a user who is not offered one). `history` is the
 * repair history (null while it loads). The row keeps its room while either lookup runs and in every
 * answer, and goes away only when the lookup failed.
 */
export function RootCause({ historyKey, history, historyPending = false }) {
  const { pending, answer, replace } = useRootCause(historyKey);
  const [warnings, setWarnings] = useState([]);
  const [justCreated, setJustCreated] = useState(false);
  if (!historyKey) return null;
  if (pending || historyPending) return <div className="gl-rootcause is-loading" aria-hidden="true" />;
  const view = rootCauseView(answer, history);
  if (!view) return null;

  async function onCreated(result) {
    setWarnings(warningsOf(result));
    setJustCreated(true);
    replace(afterCreate(result));
    // Read it back for the new work item's status; what we already show is enough if that fails.
    try {
      const fresh = await api.getRootCause();
      if (fresh?.rootCause) replace(fresh);
    } catch {
      /* keep the answer from the create */
    }
  }

  return (
    // Polite: a screen reader hears where the cause is tracked once the work item exists.
    <section className="gl-rootcause" aria-label="Root cause of this repeat failure" aria-live="polite">
      {view.kind === 'offer' ? <Offer history={history} onCreated={onCreated} /> : null}
      {view.kind === 'none' ? <p className="gl-caption">No root-cause work item is linked to these repairs.</p> : null}
      {view.kind === 'tracked' || view.kind === 'hidden' ? <Tracked view={view} warnings={warnings} focus={justCreated} /> : null}
    </section>
  );
}
