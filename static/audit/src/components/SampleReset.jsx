import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import { IssueKey, Spinner, VerdictPill } from './ui.jsx';
import { VerdictGlyph } from './Icons.jsx';
import './sampleReset.css';

/*
 * "Reset live samples" (src/resolvers/sampleReset.js): after a demo run, put the used live samples back to
 * their before photo so the same scenarios can be verified again. A confirm step lists every live sample
 * (what will change on each), then each one is reset in turn with its own result.
 */

async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new Error(e?.message || "Couldn't reach Ghostline. Try again in a moment.");
  }
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a used sample carries now, in words (the confirm list). */
function usedWhat(it) {
  const removes = Array.isArray(it.removes) ? it.removes : [];
  const evidence = removes.filter((f) => /^ghostline-evidence-/i.test(String(f))).length;
  const photos = removes.length - evidence;
  const parts = [];
  if (photos) parts.push(photos === 1 ? 'after photo' : `${photos} after photos`);
  if (evidence) parts.push(evidence === 1 ? 'evidence image' : `${evidence} evidence images`);
  let text = parts.join(' and ');
  if (it.done) text = text ? `${text}, in Done` : 'in Done';
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : '';
}

export function SampleReset({ projectKey, toast, onReset }) {
  const [phase, setPhase] = useState('idle'); // idle | loading | confirm | running | finished
  const [items, setItems] = useState([]);
  const [results, setResults] = useState({}); // issueKey -> {state: 'running'|'reset'|'error', text}
  const [error, setError] = useState(null);
  const headRef = useRef(null);
  const triggerRef = useRef(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // A different project resets the dialog.
  useEffect(() => {
    setPhase('idle');
    setItems([]);
    setResults({});
    setError(null);
  }, [projectKey]);

  // The confirm, running and finished views each replace the button that had focus: keep focus on the sheet.
  useEffect(() => {
    if (['confirm', 'running', 'finished'].includes(phase)) headRef.current?.focus();
  }, [phase]);

  const used = items.filter((i) => i.used && !i.busy);
  const busy = items.filter((i) => i.used && i.busy);

  async function open() {
    setPhase('loading');
    setError(null);
    setResults({});
    try {
      const r = await call('sampleResetAllLive', { projectKey, dryRun: true });
      if (!live.current) return;
      setItems(Array.isArray(r?.items) ? r.items : []);
      setPhase('confirm');
    } catch (e) {
      if (!live.current) return;
      setError(e.message);
      setPhase('idle');
    }
  }

  function close() {
    setPhase('idle');
    setItems([]);
    setResults({});
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  async function run() {
    setPhase('running');
    let ok = 0;
    let failed = 0;
    const resetKeys = [];
    for (const it of used) {
      setResults((r) => ({ ...r, [it.issueKey]: { state: 'running', text: 'Resetting' } }));
      try {
        const res = await call('sampleResetLive', { issueKey: it.issueKey });
        ok += 1;
        resetKeys.push(it.issueKey);
        const text = res?.warning || (res?.alreadyReady ? 'Nothing to reset' : res?.reopenedTo ? `Reset and moved back to ${res.reopenedTo}` : 'Reset');
        setResults((r) => ({ ...r, [it.issueKey]: { state: res?.warning ? 'warning' : 'reset', text } }));
      } catch (e) {
        failed += 1;
        setResults((r) => ({ ...r, [it.issueKey]: { state: 'error', text: e.message } }));
      }
      if (!live.current) return;
    }
    setPhase('finished');
    if (ok) onReset?.(resetKeys);
    if (failed) toast?.('error', `${plural(failed, 'live sample')} could not be reset. See the list for what to do.`);
    else toast?.('success', `${plural(ok, 'live sample')} reset in ${projectKey}. Open one to verify it again.`);
  }

  return (
    <div className="sample-reset" role="group" aria-label="Reset live samples">
      <div className="sample-reset__bar">
        <div className="sample-reset__lede">
          <h3>Run the sample again</h3>
          <p className="muted small">
            A live sample keeps its after photo and verdict after a run. Reset puts the used ones in {projectKey} back to their before photo,
            so you can verify them again.
          </p>
        </div>
        {(phase === 'idle' || phase === 'loading') && (
          <button ref={triggerRef} type="button" className="btn" onClick={open} disabled={phase === 'loading'} aria-haspopup="dialog" aria-busy={phase === 'loading' ? true : undefined}>
            {phase === 'loading' ? <Spinner label="Finding live samples" decorative /> : null}
            {phase === 'loading' ? 'Finding live samples' : 'Reset live samples'}
          </button>
        )}
      </div>
      {error && (
        <p className="sample-reset__note sample-reset__note--error" role="alert">
          <VerdictGlyph verdict="fail" size={16} />
          <span>{error}</span>
        </p>
      )}

      {phase !== 'idle' && phase !== 'loading' && (
        <div
          className="sample-reset__sheet"
          role="dialog"
          aria-labelledby="sample-reset-head"
          aria-describedby="sample-reset-what"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && phase !== 'running') {
              e.stopPropagation();
              close();
            }
          }}
        >
          <h4 id="sample-reset-head" ref={headRef} tabIndex={-1}>
            {!items.length
              ? `No live samples in ${projectKey} yet`
              : phase === 'confirm'
                ? used.length
                  ? `Reset ${plural(used.length, 'live sample')} in ${projectKey}?`
                  : `All ${plural(items.length, 'live sample')} in ${projectKey} are ready`
                : phase === 'running'
                  ? `Resetting live samples in ${projectKey}`
                  : `Live samples in ${projectKey}`}
          </h4>
          {items.length > 0 && (
            <ul className="sample-reset__list">
              {items.map((it) => (
                <ResetRow key={it.issueKey} it={it} result={results[it.issueKey]} />
              ))}
            </ul>
          )}
          <p id="sample-reset-what" className="muted small sample-reset__what">
            {!items.length
              ? 'Load sample data with the open work items first.'
              : phase === 'confirm' && used.length
                ? 'Ghostline deletes their after photos and evidence images, clears the verdicts and moves Done work items back to To Do. Before photos and comments stay. Closed history samples are not changed.'
                : phase === 'confirm'
                  ? 'Nothing to reset: every live sample has only its before photo.'
                  : phase === 'running'
                    ? 'One work item at a time. Keep this page open until the list is finished.'
                    : 'Open a work item and use the sample after photo in the Ghostline panel to verify it again.'}
          </p>
          {busy.length > 0 && phase === 'confirm' && (
            <p className="sample-reset__note sample-reset__note--warning">
              <VerdictGlyph verdict="uncertain" size={16} />
              <span>
                Ghostline is still checking {busy.map((b) => b.issueKey).join(', ')}. {busy.length === 1 ? 'It is' : 'They are'} skipped until the
                check finishes.
              </span>
            </p>
          )}
          <div className="sample-reset__actions">
            {phase === 'confirm' && used.length > 0 && (
              <button type="button" className="btn btn--primary" onClick={run}>
                Reset {plural(used.length, 'sample')}
              </button>
            )}
            {phase !== 'running' && (
              <button type="button" className={`btn ${phase === 'confirm' && used.length ? 'btn--subtle' : ''}`} onClick={close}>
                {phase === 'confirm' && used.length ? 'Cancel' : 'Close'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ResetRow({ it, result }) {
  const state = result?.state || (it.used ? (it.busy ? 'busy' : 'used') : 'ready');
  const glyph = { running: null, reset: 'pass', warning: 'uncertain', error: 'fail', used: 'pending', busy: 'pending', ready: 'skipped' }[state];
  const nowReady = !it.used || state === 'reset' || state === 'warning';
  return (
    <li className={`sample-reset__row sample-reset__row--${state}`}>
      <span className="sample-reset__icon" aria-hidden={state !== 'running'}>
        {state === 'running' ? (
          <Spinner label="Resetting" />
        ) : (
          <VerdictGlyph verdict={glyph} size={16} />
        )}
      </span>
      <IssueKey issueKey={it.issueKey} />
      <span className="sample-reset__summary">
        {it.summary || it.caseId}
        {result?.text && <span className={`sample-reset__result sample-reset__result--${state}`}>{result.text}</span>}
      </span>
      <span className="sample-reset__state">
        {nowReady ? (
          <span className="muted small">Ready for after photo</span>
        ) : (
          <>
            {it.verdict ? <VerdictPill verdict={it.verdict} size="sm" /> : null}
            <span className="muted small">{it.busy ? 'Being checked, skipped' : usedWhat(it) || 'Used'}</span>
          </>
        )}
      </span>
    </li>
  );
}
