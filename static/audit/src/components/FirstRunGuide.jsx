import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../lib/api.js';
import {
  DISMISS_KEY,
  GUIDE_AUDIT_DAYS,
  blockCandidate,
  blockedKey,
  deriveSteps,
  guideMode,
  liveSuggestions,
  liveVerdictOf,
  readBlocked,
  sampleCandidates,
} from '../lib/firstRun.js';
import { SAMPLE_MANIFEST_URL, parseManifest, scenarioTest, sleep } from '../lib/samplePlan.js';
import { GuideSpecimen } from './GuideSpecimen.jsx';
import { VerdictGlyph } from './Icons.jsx';
import { verdictWord } from './copy.js';
import { IssueKey, Spinner } from './ui.jsx';
import './firstRun.css';

function readHidden() {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}
function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
// The block result for this visit, kept here too: with storage blocked, a reload of the guide still finds it.
const memBlocked = new Map();
function writeBlocked(projectKey, value) {
  memBlocked.set(projectKey, value);
  try {
    window.localStorage.setItem(blockedKey(projectKey), JSON.stringify(value));
  } catch {
    /* blocked storage: the step stays done for this visit only */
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
      let liveVerdict = null;
      for (const key of sampleCandidates(projectKey, projects)) {
        const s = await api.sampleStatus(key).catch(() => null);
        if (s?.issues?.length) {
          sampleKey = key;
          issues = s.issues;
          liveVerdict = liveVerdictOf(s.liveVerdict);
          break;
        }
      }
      const currentRun = (await currentReport)?.run || null;
      const sampleRun = !sampleKey ? null : sampleKey === projectKey ? currentRun : (await api.getAuditReport(sampleKey).catch(() => null))?.run || null;
      if (alive) setInfo({ loaded: true, projectKey, sampleKey, issues, liveVerdict, currentRun, sampleRun });
    })();
    return () => {
      alive = false;
    };
  }, [projectKey, projects, reloadToken]);

  // Scenario words for the open sample work items ("Not fixed", "Reused photo"), from the bundled manifest.
  const hasSample = Boolean(info.sampleKey);
  useEffect(() => {
    if (!hasSample || cases.length) return;
    fetch(SAMPLE_MANIFEST_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setCases(parseManifest(j).cases))
      .catch(() => {});
  }, [hasSample, cases.length]);

  // The Done gate on the sample project: read after the rest so it never delays the guide.
  const [gateStatus, setGateStatus] = useState(null); // sampleGateStatus / sampleEnableGate answer
  const [gateBusy, setGateBusy] = useState(null); // 'check' | 'enable' | null
  const [blocked, setBlocked] = useState(null);
  const sampleKey = info.sampleKey || null;
  useEffect(() => {
    setBlocked(sampleKey ? readBlocked(storage(), sampleKey) || memBlocked.get(sampleKey) || null : null);
    if (!sampleKey) {
      setGateStatus(null);
      return undefined;
    }
    let alive = true;
    api
      .sampleGateStatus(sampleKey)
      .then((g) => alive && setGateStatus(g))
      .catch((e) => alive && setGateStatus({ projectKey: sampleKey, on: null, error: e.message }));
    return () => {
      alive = false;
    };
  }, [sampleKey, reloadToken]);

  const gateAction = useCallback(
    async (kind) => {
      if (!sampleKey) return null;
      setGateBusy(kind);
      try {
        const g = kind === 'enable' ? await api.sampleEnableGate(sampleKey) : await api.sampleGateStatus(sampleKey);
        setGateStatus(g);
        return g;
      } catch (e) {
        setGateStatus((prev) => ({ ...(prev || {}), projectKey: sampleKey, on: prev?.on ?? null, error: e.message }));
        throw e;
      } finally {
        setGateBusy(null);
      }
    },
    [sampleKey],
  );
  const tryDone = useCallback(
    async (issueKey) => {
      const r = await api.sampleTryDone(issueKey);
      if (r?.blocked && sampleKey) {
        const value = { issueKey, message: r.message, status: r.status || null, at: Date.now() };
        writeBlocked(sampleKey, value);
        setBlocked(value);
      }
      return r;
    },
    [sampleKey],
  );

  const derived = useMemo(
    () => deriveSteps({ sampleKey: info.sampleKey, issues: info.issues, run: info.sampleRun, gate: gateStatus, blocked, liveVerdict: info.liveVerdict }),
    [info, gateStatus, blocked],
  );
  const suggestions = useMemo(() => liveSuggestions(info.issues, cases), [info.issues, cases]);
  // "Move to Done" picks from every open sample, not just the three suggested: one may already pass.
  const openSamples = useMemo(() => liveSuggestions(info.issues, cases, 99), [info.issues, cases]);
  const candidate = useMemo(() => blockCandidate(openSamples), [openSamples]);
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

  const gate = useMemo(
    () => ({
      status: gateStatus,
      busy: gateBusy,
      blocked,
      candidate,
      openCount: openSamples.length,
      check: () => gateAction('check'),
      enable: () => gateAction('enable'),
      tryDone,
    }),
    [gateStatus, gateBusy, blocked, candidate, openSamples, gateAction, tryDone],
  );

  return { info, derived, suggestions, mode, hide, unhide, gate };
}

const STEP_WORD = { done: 'Done', next: 'Next step', ready: 'To do', waiting: 'To do' };

/** Done: the pass check. Not done yet: a plain hollow circle, since the next move is the user's (the dotted ring means running). */
function StepGlyph({ state }) {
  if (state === 'done') return <VerdictGlyph verdict="pass" size={16} className="guide-step__glyph guide-step__glyph--done" />;
  return (
    <svg
      className={`gl-icon guide-step__glyph guide-step__glyph--${state}`}
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="6.25" />
    </svg>
  );
}

function Suggestions({ items, compact = false, showScenario = true }) {
  if (!items.length) return null;
  return (
    <ul className={`guide-live ${compact ? 'guide-live--inline' : ''}`}>
      {items.map((it) => {
        const t = scenarioTest(it.scenario);
        return (
          <li key={it.issueKey} className="guide-live__item">
            <IssueKey issueKey={it.issueKey} />
            {!compact && <span className="guide-live__summary">{it.summary}</span>}
            {showScenario && t && (
              // What the sample tests, not how it should end: the verdict comes from the check (as in the panel tour).
              <span className="pill pill--sm" title={t.sentence}>
                Tests: {t.short}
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
export function FirstRunGuide({ mode, info, derived, suggestions, gate = null, projectName, sampleName, onOpenSample, onAuditStarted, onShowSampleAudit, onHide, onShowAll, toast }) {
  const [auditState, setAuditState] = useState('idle'); // idle | waiting | starting
  const sampleKey = info.sampleKey;
  // The audit below is the sample's only when the sample project is the one shown.
  const sampleShown = Boolean(sampleKey) && info.projectKey === sampleKey;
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
            <strong>
              Getting started, {derived.doneCount} of {derived.total} done.
            </strong>{' '}
            {nextId === 'verify'
              ? 'Next: open one of these work items and select Use the sample after photo in its Ghostline panel.'
              : nextId === 'audit'
                ? `Next: run the audit of ${sampleKey}.`
                : nextId === 'gate'
                  ? `Next: turn on the Done gate for ${sampleKey}.`
                  : nextId === 'block'
                    ? 'Last step: see the Done gate block a fake fix.'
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
        <div className="guide__intro">
          <h2 className="display" id="guide-title">
            See a repair that was closed as fixed, and wasn&rsquo;t.
          </h2>
          <p className="lede">
            Ghostline checks the before and after photos on work items closed as Done. Try it on a sample facilities project in about five
            minutes. Nothing outside the sample project changes.
          </p>
        </div>
        <GuideSpecimen />
      </div>

      <div className="guide__grid">
        <ol className="guide-steps">
          <li className={`guide-step guide-step--${step.sample.state}`}>
            <StepGlyph state={step.sample.state} />
            <div className="guide-step__body">
              <h3 className="guide-step__title">Load sample data</h3>
              <p className="guide-step__text">
                {step.sample.done
                  ? `${derived.history} closed and ${derived.live} open work items with photos are in ${where}.`
                  : 'Creates the project GHST with 24 facilities work items, each with before and after photos: 16 closed as Done, 8 still open. You can select an existing project instead.'}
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
                  ? sampleShown
                    ? `The audit of ${sampleKey} is below: the closed work items whose after photo still shows the problem, or came from another work item.`
                    : `Open the audit of ${sampleKey} to see the closed work items whose after photo still shows the problem, or came from another work item.`
                  : 'Ghostline checks every work item closed as Done and shows the ones whose after photo still shows the problem, or was reused from another work item. It takes about a minute.'}
              </p>
            </div>
            <div className="guide-step__side">
              <span className="guide-step__state">{STEP_WORD[step.audit.state]}</span>
              {step.audit.done && !sampleShown && (
                <button type="button" className="btn btn--subtle btn--sm" onClick={() => onShowSampleAudit?.(sampleKey)}>
                  Open the audit of {sampleKey}
                </button>
              )}
              {!step.audit.done && (
                <button type="button" className={`btn ${step.audit.state === 'next' ? 'btn--primary' : ''}`} onClick={runAudit} disabled={!step.sample.done || busy} aria-busy={busy ? true : undefined}>
                  {busy && <Spinner label="Starting audit" decorative />}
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
                {step.verify.done ? (
                  <>
                    Ghostline checked the after photo on <IssueKey issueKey={info.liveVerdict?.issueKey} /> live. Verdict:{' '}
                    {verdictWord(info.liveVerdict?.verdict)}. Open the work item to see why in its Ghostline panel.
                  </>
                ) : (
                  'Open a work item, then in its Ghostline panel select Use the sample after photo. The verdict appears in under a minute, no phone needed.'
                )}
              </p>
              {step.sample.done ? <Suggestions items={suggestions} /> : null}
            </div>
            <div className="guide-step__side">
              <span className="guide-step__state">{STEP_WORD[step.verify.state]}</span>
            </div>
          </li>

          <GateStep step={step.gate} sampleKey={sampleKey} gate={gate} toast={toast} />
          <BlockStep step={step.block} sampleKey={sampleKey} gate={gate} candidate={gate?.candidate ?? blockCandidate(suggestions)} toast={toast} />
        </ol>
      </div>

      <p className="guide__foot">
        <button type="button" className="btn btn--link" onClick={onHide}>
          Hide the guide
        </button>
        {mode === 'landing' && !sampleKey
          ? ` to audit ${projectName || 'your own project'} with your own photos. Getting started, at the top of the page, brings it back.`
          : '. Getting started, at the top of the page, brings it back.'}
      </p>
    </section>
  );
}

/** Opens a page of this Jira site (the workflow settings) in a new tab. */
function openJiraPath(path, e) {
  e?.preventDefault();
  router.open(path).catch(() => {});
}

/** Step 4: the Done gate on the sample project's workflow. Added by the installer; a button or four clicks otherwise. */
function GateStep({ step, sampleKey, gate, toast }) {
  const status = gate?.status || null;
  const busy = gate?.busy || null;
  const manualSteps = status?.manual || null;
  const steps = Array.isArray(manualSteps?.steps) ? manualSteps.steps : [];
  const linkText = manualSteps?.linkText || null;
  const loading = Boolean(sampleKey) && !status;
  const run = async (kind) => {
    try {
      const g = kind === 'enable' ? await gate.enable() : await gate.check();
      if (g?.on) toast?.('success', `The Done gate is on for ${sampleKey}.`);
    } catch (e) {
      toast?.('error', e.message);
    }
  };
  let text;
  if (!sampleKey) text = 'Adds Ghostline to the Done transition of the sample project, so Jira refuses Done until the after photo shows the fix.';
  else if (step.done) text = `Jira asks Ghostline before any work item in ${sampleKey} moves to Done, and refuses it until the after photo shows the fix.`;
  else if (loading) text = `Checking the workflow of ${sampleKey}.`;
  else if (manualSteps) text = manualSteps.reason;
  else text = `Adds Ghostline to the Done transition of ${sampleKey}, so Jira refuses Done until the after photo shows the fix. Only ${sampleKey} changes.`;

  return (
    <li className={`guide-step guide-step--${step.state}`}>
      <StepGlyph state={step.state} />
      <div className="guide-step__body">
        <h3 className="guide-step__title">Turn on the Done gate</h3>
        <p className="guide-step__text">{text}</p>
        {!step.done && steps.length > 0 && (
          <p className="guide-step__text">
            {manualSteps.kind === 'enforce' ? 'Then select Check again:' : 'Add it by hand, then select Check again:'}
          </p>
        )}
        {!step.done && steps.length > 0 && (
          <ol className="guide-manual" aria-label={manualSteps.kind === 'enforce' ? 'Enforce the Done gate' : 'Add the Done gate by hand'}>
            {steps.map((t, i) => (
              <li key={i}>
                {i === 0 && linkText && t.startsWith(linkText) ? (
                  <>
                    <a className="link-btn" href={manualSteps.path} onClick={(e) => openJiraPath(manualSteps.path, e)}>
                      {linkText}
                    </a>
                    {t.slice(linkText.length)}
                  </>
                ) : (
                  t
                )}
              </li>
            ))}
          </ol>
        )}
        {status?.error && !manualSteps && <p className="guide-note guide-note--warn">{status.error}</p>}
      </div>
      <div className="guide-step__side">
        <span className="guide-step__state">{loading ? 'Checking' : STEP_WORD[step.state]}</span>
        {sampleKey && !step.done && !loading && !manualSteps && (
          <button type="button" className={`btn ${step.state === 'next' ? 'btn--primary' : ''}`} onClick={() => run('enable')} disabled={Boolean(busy)} aria-busy={busy === 'enable' ? true : undefined}>
            {busy === 'enable' && <Spinner label="Adding the Done gate" decorative />}
            {busy === 'enable' ? 'Adding Done gate' : 'Add Done gate'}
          </button>
        )}
        {sampleKey && !step.done && !loading && manualSteps && (
          <button type="button" className="btn" onClick={() => run('check')} disabled={Boolean(busy)} aria-busy={busy === 'check' ? true : undefined}>
            {busy === 'check' && <Spinner label="Checking the workflow" decorative />}
            {busy === 'check' ? 'Checking' : 'Check again'}
          </button>
        )}
      </div>
    </li>
  );
}

/** Step 5: move an open sample to Done as the user, and show what Jira says. */
function BlockStep({ step, sampleKey, gate, candidate, toast }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const blocked = gate?.blocked || null;
  const gateOn = gate?.status?.on === true;
  const shown = result || (blocked ? { attempted: true, blocked: true, message: blocked.message, status: blocked.status, issueKey: blocked.issueKey } : null);
  const target = result?.issueKey || blocked?.issueKey || candidate?.issueKey || null;

  const tryIt = async () => {
    if (!candidate || !gate) return;
    setBusy(true);
    try {
      const r = await gate.tryDone(candidate.issueKey);
      setResult({ ...r, issueKey: candidate.issueKey });
      if (r?.moved) toast?.('error', r.message);
    } catch (e) {
      toast?.('error', e.message);
    } finally {
      setBusy(false);
    }
  };

  let text;
  if (shown?.blocked) text = null;
  else if (!gateOn) text = 'Once the Done gate is on, Ghostline tries to move an open sample work item to Done as you, and Jira refuses it.';
  else if (!candidate && gate?.openCount > 0)
    text = `Every open sample work item in ${sampleKey} already passed, so Jira would let it through. Reset the live samples to try again.`;
  else if (!candidate) text = `There is no open sample work item in ${sampleKey} to try. Load the sample data again.`;
  else
    text = `Ghostline tries to move ${candidate.issueKey} to Done as you. ${
      candidate.verified ? 'Its after photo doesn’t show the fix' : 'It has no after photo yet'
    }, so Jira should refuse it.`;

  return (
    <li className={`guide-step guide-step--${step.state}`}>
      <StepGlyph state={step.state} />
      <div className="guide-step__body">
        <h3 className="guide-step__title">See the gate block a fake fix</h3>
        {text && <p className="guide-step__text">{text}</p>}
        {!shown?.blocked && gateOn && candidate && <Suggestions items={[candidate]} showScenario={false} />}
        {shown?.blocked && (
          <div className="guide-refusal" role="status">
            <p className="guide-refusal__lead">
              <VerdictGlyph verdict="fail" size={16} className="guide-refusal__glyph" />
              <span>
                Jira refused to move <IssueKey issueKey={target} /> to Done{shown.status ? `. It is still in ${shown.status}.` : '.'}
              </span>
            </p>
            <blockquote className="guide-refusal__message">{shown.message}</blockquote>
          </div>
        )}
        {shown && !shown.blocked && shown.message && (
          <p className={`guide-note ${shown.moved ? 'guide-note--warn' : ''}`} role="status">
            {shown.message}
          </p>
        )}
      </div>
      <div className="guide-step__side">
        <span className="guide-step__state">{STEP_WORD[step.state]}</span>
        {gateOn && candidate && (
          <button type="button" className={`btn ${step.state === 'next' ? 'btn--primary' : step.done ? 'btn--subtle btn--sm' : ''}`} onClick={tryIt} disabled={busy} aria-busy={busy ? true : undefined}>
            {busy && <Spinner label="Moving to Done" decorative />}
            {busy ? 'Moving to Done' : 'Move to Done'}
          </button>
        )}
      </div>
    </li>
  );
}
