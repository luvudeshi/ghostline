import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import {
  DISMISS_KEY,
  GUIDE_AUDIT_DAYS,
  deriveSteps,
  guideMode,
  liveSuggestions,
  sampleCandidates,
} from '../lib/firstRun.js';
import { SAMPLE_MANIFEST_URL, parseManifest, scenarioMeta, sleep } from '../lib/samplePlan.js';
import { VerdictGlyph } from './Icons.jsx';
import { IssueKey, Spinner } from './ui.jsx';
import './firstRun.css';

function readHidden() {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}
function writeHidden(v) {
  try {
    if (v) window.localStorage.setItem(DISMISS_KEY, '1');
    else window.localStorage.removeItem(DISMISS_KEY);
  } catch {
    /* storage can be blocked in the Jira iframe: the guide then hides for this visit only */
  }
}

/**
 * What the getting-started guide needs, all read from Jira: the sample work items (sampleStatus) and the
 * latest audit of the current and the sample project. Reloads when `reloadToken` changes.
 */
export function useFirstRun({ projectKey, projects, reloadToken, forced = false }) {
  const [info, setInfo] = useState({ loaded: false });
  const [cases, setCases] = useState([]);
  const [hiddenByUser, setHiddenByUser] = useState(readHidden);

  useEffect(() => {
    if (projects === null || projects === undefined) return undefined;
    let alive = true;
    (async () => {
      const currentReport = projectKey ? api.getAuditReport(projectKey).catch(() => null) : Promise.resolve(null);
      let sampleKey = null;
      let issues = [];
      for (const key of sampleCandidates(projectKey, projects)) {
        const s = await api.sampleStatus(key).catch(() => null);
        if (s?.issues?.length) {
          sampleKey = key;
          issues = s.issues;
          break;
        }
      }
      const currentRun = (await currentReport)?.run || null;
      const sampleRun = !sampleKey ? null : sampleKey === projectKey ? currentRun : (await api.getAuditReport(sampleKey).catch(() => null))?.run || null;
      if (alive) setInfo({ loaded: true, projectKey, sampleKey, issues, currentRun, sampleRun });
    })();
    return () => {
      alive = false;
    };
  }, [projectKey, projects, reloadToken]);

  // Scenario words for the open sample work items ("Still broken", "Reused photo"), from the bundled manifest.
  const hasSample = Boolean(info.sampleKey);
  useEffect(() => {
    if (!hasSample || cases.length) return;
    fetch(SAMPLE_MANIFEST_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setCases(parseManifest(j).cases))
      .catch(() => {});
  }, [hasSample, cases.length]);

  const derived = useMemo(() => deriveSteps({ sampleKey: info.sampleKey, issues: info.issues, run: info.sampleRun }), [info]);
  const suggestions = useMemo(() => liveSuggestions(info.issues, cases), [info.issues, cases]);
  // 'pending' only until the first answer; after that a reload (another project, a finished install) keeps
  // showing the last answer until the new one arrives, so the dashboard never blinks.
  const mode = !info.loaded
    ? 'pending'
    : guideMode({
        loaded: true,
        projectKey: info.projectKey,
        sampleKey: info.sampleKey,
        sampleRun: info.sampleRun,
        currentRun: info.currentRun,
        allDone: derived.allDone,
        hiddenByUser,
        forced,
      });

  const hide = useCallback(() => {
    writeHidden(true);
    setHiddenByUser(true);
  }, []);
  const unhide = useCallback(() => {
    writeHidden(false);
    setHiddenByUser(false);
  }, []);

  return { info, derived, suggestions, mode, hide, unhide };
}

const STEP_WORD = { done: 'Done', next: 'Next', ready: 'Ready', waiting: 'Not yet' };

function StepGlyph({ state }) {
  return <VerdictGlyph verdict={state === 'done' ? 'pass' : 'pending'} size={16} className={`guide-step__glyph guide-step__glyph--${state}`} />;
}

function Suggestions({ items, compact = false }) {
  if (!items.length) return null;
  return (
    <ul className={`guide-live ${compact ? 'guide-live--inline' : ''}`}>
      {items.map((it) => {
        const m = scenarioMeta(it.scenario);
        return (
          <li key={it.issueKey} className="guide-live__item">
            <IssueKey issueKey={it.issueKey} />
            {!compact && <span className="guide-live__summary">{it.summary}</span>}
            {it.scenario && (
              <span className={`pill pill--${m.tone} pill--sm`} title={m.hint}>
                {m.label}
              </span>
            )}
            {it.verified && <span className="guide-live__done">After photo added</span>}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Getting started on a site with nothing to audit: load the sample data, run the audit, verify a fix live.
 * Replaces the empty dashboard ('landing'), sits above it in full ('open') or as one line ('strip').
 */
export function FirstRunGuide({ mode, info, derived, suggestions, projectName, sampleName, onOpenSample, onAuditStarted, onHide, onShowAll, toast }) {
  const [auditState, setAuditState] = useState('idle'); // idle | waiting | starting
  const sampleKey = info.sampleKey;
  const step = Object.fromEntries(derived.steps.map((s) => [s.id, s]));

  const runAudit = async () => {
    if (!sampleKey) return;
    setAuditState('waiting');
    try {
      // Jira's search index lags a few seconds behind just-closed work items, and the audit finds them through it.
      const expected = derived.history;
      const deadline = Date.now() + 10000;
      while (expected && Date.now() < deadline) {
        const s = await api.sampleStatus(sampleKey, { indexOnly: true }).catch(() => null);
        const seen = (s?.issues || []).filter((i) => i.done && String(i.caseId || '').startsWith('history')).length;
        if (seen >= expected) break;
        await sleep(1500);
      }
      setAuditState('starting');
      await api.startAudit(sampleKey, GUIDE_AUDIT_DAYS);
      onAuditStarted?.(sampleKey);
    } catch (e) {
      toast?.('error', e.message);
    } finally {
      setAuditState('idle');
    }
  };

  if (mode === 'strip') {
    const nextId = derived.next;
    return (
      <section className="guide-strip" aria-label="Getting started">
        <span className="guide-strip__marks" aria-hidden="true">
          {derived.steps.map((s) => (
            <StepGlyph key={s.id} state={s.state === 'done' ? 'done' : 'next'} />
          ))}
        </span>
        <div className="guide-strip__text">
          <p>
            <strong>Getting started, {derived.doneCount} of 3 done.</strong>{' '}
            {nextId === 'verify'
              ? 'Last step: open one of these work items and select Use the sample after photo in its Ghostline panel.'
              : nextId === 'audit'
                ? `Next: run the audit of ${sampleKey}.`
                : 'Next: load the sample data.'}
          </p>
          {nextId === 'verify' && <Suggestions items={suggestions} compact />}
        </div>
        <span className="guide-strip__actions">
          <button type="button" className="btn btn--subtle btn--sm" onClick={onShowAll}>
            Show all steps
          </button>
          <button type="button" className="btn btn--subtle btn--sm" onClick={onHide}>
            Hide
          </button>
        </span>
      </section>
    );
  }

  const busy = auditState !== 'idle';
  const where = sampleKey ? (sampleName ? `${sampleName} (${sampleKey})` : sampleKey) : null;

  return (
    <section className={`guide guide--${mode}`} aria-labelledby="guide-title">
      <div className="guide__head">
        <h2 className="display" id="guide-title">
          See a repair that was closed as fixed, and wasn&rsquo;t.
        </h2>
        <p className="lede">
          Ghostline checks the before and after photos on work items closed as Done. Try it on a sample facilities project in about five
          minutes. Nothing outside the sample project changes.
        </p>
      </div>

      <div className="guide__grid">
        <figure className="guide-pair" aria-label="A sample repair">
          <div className="guide-pair__photos">
            <span className="guide-pair__photo">
              <img src="./sample/live-02/before.jpg" alt="Before: a diagonal crack in a wall beside an asset tag" loading="lazy" />
              <span className="guide-pair__cap">Before</span>
            </span>
            <span className="guide-pair__photo">
              <img src="./sample/live-02/after.jpg" alt="After: the same wall, the crack still visible" loading="lazy" />
              <span className="guide-pair__cap">After</span>
            </span>
          </div>
          <figcaption>
            The technician wrote &ldquo;Crack filled and painted.&rdquo; The crack is still there. You&rsquo;ll verify this one yourself in
            step 3.
          </figcaption>
        </figure>

        <ol className="guide-steps">
          <li className={`guide-step guide-step--${step.sample.state}`}>
            <StepGlyph state={step.sample.state} />
            <div className="guide-step__body">
              <h3 className="guide-step__title">Load sample data</h3>
              <p className="guide-step__text">
                {step.sample.done
                  ? `${derived.history} closed and ${derived.live} open work items with photos are in ${where}.`
                  : 'Creates the project GHST with 24 facilities work items and real photos: 16 closed as Done, 8 still open. You can pick an existing project instead.'}
              </p>
            </div>
            <div className="guide-step__side">
              <span className="guide-step__state">{STEP_WORD[step.sample.state]}</span>
              <button type="button" className={`btn ${step.sample.done ? 'btn--subtle btn--sm' : 'btn--primary'}`} onClick={onOpenSample}>
                {step.sample.done ? 'Load again' : 'Load sample data'}
              </button>
            </div>
          </li>

          <li className={`guide-step guide-step--${step.audit.state}`}>
            <StepGlyph state={step.audit.state} />
            <div className="guide-step__body">
              <h3 className="guide-step__title">Run the audit</h3>
              <p className="guide-step__text">
                {step.audit.done
                  ? `The audit of ${sampleKey} is below: the closed work items whose after photo still shows the problem, or came from another work item.`
                  : 'Ghostline checks every work item closed as Done and shows the ones whose after photo still shows the problem, or was reused from another work item. It takes about a minute.'}
              </p>
            </div>
            <div className="guide-step__side">
              <span className="guide-step__state">{STEP_WORD[step.audit.state]}</span>
              {!step.audit.done && (
                <button type="button" className={`btn ${step.audit.state === 'next' ? 'btn--primary' : ''}`} onClick={runAudit} disabled={!step.sample.done || busy}>
                  {busy && <Spinner label="Starting audit" />}
                  {auditState === 'waiting' ? 'Waiting for Jira search' : auditState === 'starting' ? 'Starting audit' : 'Run audit'}
                </button>
              )}
            </div>
          </li>

          <li className={`guide-step guide-step--${step.verify.state}`}>
            <StepGlyph state={step.verify.state} />
            <div className="guide-step__body">
              <h3 className="guide-step__title">Verify a fix live</h3>
              <p className="guide-step__text">
                {step.verify.done
                  ? 'Ghostline checked an after photo on an open work item. Open it to see the verdict in its Ghostline panel.'
                  : 'Open a work item, then in its Ghostline panel select Use the sample after photo. The verdict appears in under a minute, no phone needed.'}
              </p>
              {step.sample.done ? <Suggestions items={suggestions} /> : null}
            </div>
            <div className="guide-step__side">
              <span className="guide-step__state">{STEP_WORD[step.verify.state]}</span>
            </div>
          </li>
        </ol>
      </div>

      <p className="guide__foot">
        <button type="button" className="btn btn--link" onClick={onHide}>
          Hide the guide
        </button>{' '}
        {mode === 'landing' && !sampleKey
          ? `to audit ${projectName || 'your own project'} with your own photos. Getting started, at the top of the page, brings it back.`
          : 'Getting started, at the top of the page, brings it back.'}
      </p>
    </section>
  );
}
