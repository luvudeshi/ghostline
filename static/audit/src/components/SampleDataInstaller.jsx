import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import { api, openIssue } from '../lib/api.js';
import {
  AFTER_WAIT_MS,
  BEFORE_CAPTURE_LEAD_MS,
  DEFAULT_CONCURRENCY,
  MAX_SEND_BYTES,
  SAMPLE_MANIFEST_URL,
  STEP_LABELS,
  bytesToBase64,
  formatElapsed,
  mimeFor,
  parseManifest,
  planInstall,
  planTotals,
  runPool,
  sampleFilename,
  scenarioTest,
  sleep,
  stampCaptureTime,
  validProjectKey,
  withRetry,
} from '../lib/samplePlan.js';
import { GhostMark, IssueKey, ProgressBar, Spinner } from './ui.jsx';
import { SampleReset } from './SampleReset.jsx';
import './sample.css';

const DEFAULT_KEY = 'GHST';
const DEFAULT_NAME = 'Ghostline Sample — Facilities';
const AUDIT_DAYS = 30;

async function call(name, payload = {}) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new Error(e?.message || "Couldn't reach Ghostline. Try again in a moment.");
  }
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

/* ---------- sample photo loading (bundled in this Custom UI under ./sample/) ---------- */
const photoCache = new Map();

async function shrink(blob) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.75, 0.65, 0.55]) {
    const out = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (out && out.size <= MAX_SEND_BYTES) return out;
  }
  throw new Error('Sample photo is too large to upload.');
}

function loadPhoto(path) {
  if (!photoCache.has(path)) {
    const p = (async () => {
      const res = await fetch(`./${String(path).replace(/^\.?\//, '')}`);
      if (!res.ok) throw new Error(`Sample photo missing from the app bundle: ${path} (HTTP ${res.status})`);
      let blob = await res.blob();
      let mimeType = mimeFor(path);
      // Leave bytes untouched when possible: "reused photo" cases rely on identical bytes.
      if (blob.size > MAX_SEND_BYTES) {
        blob = await shrink(blob);
        mimeType = 'image/jpeg';
      }
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType };
    })();
    p.catch(() => photoCache.delete(path));
    photoCache.set(path, p);
  }
  return photoCache.get(path);
}

/*
 * Capture time: the bundled photos carry EXIF with an unset clock; each distinct photo is dated
 * when it is first uploaded (a before photo a few minutes earlier, as if taken just before the
 * ticket was filed), so Ghostline's photo-date checks see real phone photos taken now. Stamped once
 * per photo content, so the reused and same-photo-twice cases stay byte-identical copies.
 */
const stampCache = new Map();
async function uploadablePhoto(path, which) {
  const photo = await loadPhoto(path);
  const key = bytesToBase64(photo.bytes);
  if (!stampCache.has(key)) {
    const at = Date.now() - (which === 'before' ? BEFORE_CAPTURE_LEAD_MS : 0);
    stampCache.set(key, { base64: bytesToBase64(stampCaptureTime(photo.bytes, at)), mimeType: photo.mimeType });
  }
  return stampCache.get(key);
}

/* The Audit tab's first-run path (load, audit, verify live) is FirstRunGuide.jsx; it opens this installer. */

/* ---------- the installer ---------- */
export function SampleDataInstaller({ projects = [], currentProjectKey, onClose, onProjectReady, onAuditStarted, toast }) {
  const [manifest, setManifest] = useState(null);
  const [manifestError, setManifestError] = useState(null);
  const [target, setTarget] = useState('new'); // 'new' | 'existing'
  const [newKey, setNewKey] = useState(DEFAULT_KEY);
  const [newName, setNewName] = useState(DEFAULT_NAME);
  const [existingKey, setExistingKey] = useState('');
  const [withHistory, setWithHistory] = useState(true);
  const [withLive, setWithLive] = useState(true);
  const [phase, setPhase] = useState('setup'); // setup | running | done
  const [rows, setRows] = useState([]); // [{id, case, issueKey, steps, done:[], state, note, error}]
  const [projectKey, setProjectKey] = useState(null);
  const [projectNote, setProjectNote] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  const [finishedAt, setFinishedAt] = useState(null);
  const [tick, setTick] = useState(0);
  const [auditState, setAuditState] = useState('idle'); // idle | starting | started
  const [afterBusy, setAfterBusy] = useState({});
  const [gate, setGate] = useState(null); // sampleEnableGate answer for the demo project: {on, manual?}
  const stopRef = useRef(false);

  useEffect(() => {
    let live = true;
    fetch(SAMPLE_MANIFEST_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((j) => live && setManifest(parseManifest(j)))
      .catch((e) => live && setManifestError(new Error(`Sample data is missing from this build (${e.message}).`)));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!existingKey && projects.length) {
      const pick = projects.find((p) => p.key === currentProjectKey) || projects[0];
      setExistingKey(pick.key);
    }
  }, [projects, currentProjectKey, existingKey]);

  useEffect(() => {
    if (phase !== 'running') return undefined;
    const h = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(h);
  }, [phase]);

  const counts = useMemo(() => {
    const cs = manifest?.cases || [];
    return { history: cs.filter((c) => c.kind === 'history').length, live: cs.filter((c) => c.kind === 'live').length };
  }, [manifest]);

  const patchRow = useCallback((id, patch) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...(typeof patch === 'function' ? patch(r) : patch) } : r)));
  }, []);

  const keyValid = target === 'existing' ? Boolean(existingKey) : validProjectKey(newKey);
  const existingGhst = projects.find((p) => p.key === newKey);

  async function ensureProject() {
    if (target === 'existing') return existingKey;
    setProjectNote(existingGhst ? `Using existing project ${newKey}.` : `Creating project ${newKey}…`);
    // Creating from a template can take longer than one resolver call: the backend hands back
    // `resume` state instead of timing out, and we call again.
    let r = await call('sampleCreateProject', { projectKey: newKey, name: newName });
    for (let i = 0; r?.pending && i < 6 && !stopRef.current; i++) {
      setProjectNote(`Still creating project ${newKey}…`);
      r = await call('sampleCreateProject', { projectKey: newKey, name: newName, resume: r.resume });
    }
    if (r?.pending) throw new Error(`Jira is taking too long to create project ${newKey}. Try again, or select an existing project.`);
    const key = r?.project?.key || newKey;
    const made = r?.created ? `Created ${r.project?.style ? `${r.project.style} ` : ''}project ${key}.` : `Using existing project ${key}.`;
    setProjectNote(made);
    onProjectReady?.(key, { created: Boolean(r?.created) });
    // The Done gate goes on before any sample closes (closing uses ghostline-exempt), and only on the demo
    // project: one this installer just created, or GHST. An existing project typed in here is left alone.
    if (!r?.created && key !== DEFAULT_KEY) return key;
    const g = await call('sampleEnableGate', { projectKey: key }).catch((e) => ({ on: null, manual: { reason: e.message } }));
    setGate(g);
    setProjectNote(
      g?.on
        ? `${made} The Done gate is on for ${key}.`
        : g?.manual?.kind === 'pending'
          ? // The backend reason says "Select Check again", but this card has no such button, and closing it makes
            // Getting started read the gate again (sampleGateStatus), which shows it on or offers Add Done gate.
            `${made} Jira is still adding the Done gate to ${key}. Getting started checks it again when you close this card.`
          : g?.manual?.kind === 'enforce'
            ? `${made} ${g.manual.reason}`
            : `${made} The Done gate is not on yet: ${g?.manual?.reason || 'Ghostline could not add it.'} Getting started shows how to add it.`,
    );
    return key;
  }

  async function runCase(row, key) {
    const c = row.case;
    let issueKey = row.issueKey;
    let warning = null;
    patchRow(row.id, { state: 'running', error: null, warning: null });
    for (const step of row.steps) {
      if (stopRef.current) {
        patchRow(row.id, { state: 'stopped', note: 'Stopped' });
        return;
      }
      patchRow(row.id, { note: STEP_LABELS[step] });
      const retry = (fn) =>
        withRetry(fn, { onRetry: (e, n) => patchRow(row.id, { note: `${STEP_LABELS[step]} (retry ${n}: ${e.message})` }) });
      if (step === 'create') {
        const r = await retry(() => call('sampleCreateIssue', { projectKey: key, caseId: c.id, kind: c.kind, meta: c.meta }));
        issueKey = r.issueKey;
        patchRow(row.id, { issueKey });
      } else if (step === 'before' || step === 'after') {
        const path = step === 'before' ? c.before : c.after;
        const photo = await uploadablePhoto(path, step);
        await retry(() =>
          call('sampleAttach', {
            issueKey,
            filename: sampleFilename(c.id, step, path),
            base64: photo.base64,
            mimeType: photo.mimeType,
            asTechnician: step === 'after',
          }),
        );
      } else if (step === 'wait') {
        await sleep(AFTER_WAIT_MS);
      } else if (step === 'comment') {
        if (c.meta.resolutionComment) await retry(() => call('sampleComment', { issueKey, text: c.meta.resolutionComment }));
      } else if (step === 'close') {
        const r = await retry(() => call('sampleClose', { issueKey }));
        warning = r?.warning || null;
      }
      patchRow(row.id, (r) => ({ done: [...r.done, step] }));
    }
    patchRow(row.id, { state: 'ok', warning, note: row.steps.length ? (c.kind === 'history' ? 'Closed with photos' : 'Open, before photo attached') : 'Already there' });
  }

  async function install({ onlyFailed = false } = {}) {
    if (!manifest) return;
    stopRef.current = false;
    setFatal(null);
    if (!(projectKey && onlyFailed)) setGate(null);
    setPhase('running');
    setFinishedAt(null);
    setStartedAt(Date.now());
    try {
      const key = projectKey && onlyFailed ? projectKey : await ensureProject();
      setProjectKey(key);
      const status = await withRetry(() => call('sampleStatus', { projectKey: key }));
      const plan = planInstall(manifest.cases, status?.issues || [], { history: withHistory, live: withLive });
      const prev = new Map(rows.map((r) => [r.id, r]));
      const fresh = plan.map((p) => ({
        id: p.case.id,
        case: p.case,
        issueKey: p.issueKey,
        steps: p.steps,
        done: [],
        state: p.steps.length ? 'pending' : 'skipped',
        note: p.steps.length ? 'Waiting' : 'Already there',
        error: null,
      }));
      const work = onlyFailed ? fresh.filter((r) => ['error', 'stopped', 'pending'].includes(prev.get(r.id)?.state)) : fresh;
      setRows(onlyFailed ? fresh.map((r) => (work.includes(r) ? r : prev.get(r.id) || r)) : fresh);

      const runSet = async (set) =>
        runPool(
          set.filter((r) => r.steps.length),
          DEFAULT_CONCURRENCY,
          async (r) => {
            try {
              await runCase(r, key);
            } catch (e) {
              patchRow(r.id, { state: 'error', error: e.message, note: 'Failed' });
            }
          },
          () => stopRef.current,
        );
      // History first: a live "came back" ticket must be newer than the closed one it repeats.
      await runSet(work.filter((r) => r.case.kind === 'history'));
      await runSet(work.filter((r) => r.case.kind !== 'history'));
      // After "Stop", rows the pool never picked up are unfinished too (counted, retryable).
      setRows((rs) => rs.map((r) => (r.state === 'pending' ? { ...r, state: 'stopped', note: 'Not started' } : r)));
    } catch (e) {
      setFatal(e);
    } finally {
      setFinishedAt(Date.now());
      setPhase('done');
    }
  }

  /** Jira's search index lags a few seconds behind; the audit finds tickets through it. */
  async function waitForSearch() {
    const expected = rows.filter((r) => r.case.kind === 'history' && ['ok', 'skipped'].includes(r.state)).length;
    if (!expected) return;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const s = await call('sampleStatus', { projectKey, indexOnly: true }).catch(() => null);
      const done = (s?.issues || []).filter((i) => i.done && String(i.caseId || '').startsWith('history')).length;
      if (done >= expected) return;
      await sleep(1500);
    }
  }

  async function runAudit() {
    setAuditState('waiting');
    try {
      await waitForSearch();
      setAuditState('starting');
      await api.startAudit(projectKey, AUDIT_DAYS);
      setAuditState('started');
      onAuditStarted?.(projectKey);
    } catch (e) {
      setAuditState('idle');
      toast?.('error', e.message);
    }
  }

  async function attachSampleAfter(row) {
    setAfterBusy((b) => ({ ...b, [row.id]: 'busy' }));
    try {
      const photo = await uploadablePhoto(row.case.after, 'after');
      await withRetry(() =>
        call('sampleAttach', {
          issueKey: row.issueKey,
          filename: sampleFilename(row.case.id, 'after', row.case.after),
          base64: photo.base64,
          mimeType: photo.mimeType,
          asTechnician: true,
        }),
      );
      if (row.case.meta.resolutionComment) await call('sampleComment', { issueKey: row.issueKey, text: row.case.meta.resolutionComment });
      setAfterBusy((b) => ({ ...b, [row.id]: 'done' }));
      toast?.('success', `${row.issueKey}: after photo attached. Open it and select Verify attached photo in the Ghostline panel.`);
    } catch (e) {
      setAfterBusy((b) => ({ ...b, [row.id]: null }));
      toast?.('error', `${row.issueKey}: ${e.message}`);
    }
  }

  /* ---------- render ---------- */
  const totals = planTotals(rows);
  const stepTotal = rows.reduce((n, r) => n + r.steps.length, 0);
  const stepDone = rows.reduce((n, r) => n + r.done.length, 0);
  const finishedCases = rows.filter((r) => ['ok', 'skipped'].includes(r.state)).length;
  const failed = rows.filter((r) => ['error', 'stopped'].includes(r.state));
  const pct = stepTotal ? (stepDone / stepTotal) * 100 : phase === 'done' ? 100 : 0;
  const elapsed = startedAt ? (finishedAt || Date.now()) - startedAt : 0;
  void tick;
  const liveRows = rows.filter((r) => r.case.kind === 'live' && r.issueKey);
  const createdCount = rows.filter((r) => r.state === 'ok' && r.steps.length).length;

  return (
    <section className="card sample" aria-label="Sample data installer">
      <div className="card__head card__head--wrap">
        <div className="sample__title">
          <GhostMark size={24} />
          <div>
            <h2>Sample data</h2>
            <p className="muted small">
              Realistic facilities work items with before and after photos, so you can try Ghostline without taking any photos.
            </p>
          </div>
        </div>
        <button type="button" className="btn btn--subtle btn--sm" onClick={onClose} disabled={phase === 'running'}>
          Close
        </button>
      </div>

      {manifestError && (
        <div className="banner banner--error" role="alert">
          {manifestError.message}
        </div>
      )}

      {phase === 'setup' && (
        <>
          <div className="sample__targets" role="radiogroup" aria-label="Where to load the sample data">
            <label className={`sample-target ${target === 'new' ? 'is-on' : ''}`}>
              <input type="radio" name="sample-target" checked={target === 'new'} onChange={() => setTarget('new')} />
              <span className="sample-target__body">
                <strong>Create a sample project</strong>
                <span className="muted small">Recommended. Keeps sample work items out of your real projects. Needs Jira admin rights.</span>
                {target === 'new' && (
                  <span className="sample-target__fields">
                    <span className="field">
                      <span className="field__label">Key</span>
                      <input
                        className="search sample-key"
                        aria-label="Project key"
                        value={newKey}
                        maxLength={10}
                        onChange={(e) => setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                        aria-invalid={!validProjectKey(newKey)}
                      />
                    </span>
                    <span className="field field--grow">
                      <span className="field__label">Name</span>
                      <input className="search" aria-label="Project name" value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} />
                    </span>
                  </span>
                )}
                {target === 'new' && existingGhst && <span className="small sample-ok">{newKey} already exists: sample data will be added to it.</span>}
              </span>
            </label>
            <label className={`sample-target ${target === 'existing' ? 'is-on' : ''}`}>
              <input type="radio" name="sample-target" checked={target === 'existing'} onChange={() => setTarget('existing')} disabled={!projects.length} />
              <span className="sample-target__body">
                <strong>Use an existing project</strong>
                <span className="muted small">Any project where you can create work items. Sample work items are labeled ghostline-sample.</span>
                {target === 'existing' && (
                  <select className="select" aria-label="Project" value={existingKey} onChange={(e) => setExistingKey(e.target.value)}>
                    {projects.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name} ({p.key})
                      </option>
                    ))}
                  </select>
                )}
              </span>
            </label>
          </div>

          <div className="sample__what">
            <label className="sample-check">
              <input type="checkbox" checked={withHistory} onChange={(e) => setWithHistory(e.target.checked)} />
              <span>
                <strong>{counts.history || 16} closed work items</strong> with before and after photos, for the retroactive audit
              </span>
            </label>
            <label className="sample-check">
              <input type="checkbox" checked={withLive} onChange={(e) => setWithLive(e.target.checked)} />
              <span>
                <strong>{counts.live || 8} open work items</strong> with a before photo, to verify a fix live in the Ghostline panel
              </span>
            </label>
            {manifest && <ScenarioLegend cases={manifest.cases} />}
          </div>

          <div className="sample__go">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => install()}
              disabled={!manifest || !keyValid || (!withHistory && !withLive)}
            >
              {manifest ? 'Load sample data' : <Spinner label="Loading sample manifest" />}
            </button>
            <span className="muted small">Takes 1 to 3 minutes. Safe to run again: anything already loaded is skipped.</span>
          </div>
          {/* Used live samples from an earlier run: put them back to their before photo. */}
          {(target === 'existing' ? existingKey : existingGhst ? newKey : null) && (
            <SampleReset projectKey={target === 'existing' ? existingKey : newKey} toast={toast} />
          )}
        </>
      )}

      {phase !== 'setup' && (
        <>
          <div className="sample__progress">
            <div className="sample__progress-top">
              <strong aria-live="polite">
                {phase === 'running'
                  ? projectKey
                    ? `Loading sample data into ${projectKey}…`
                    : projectNote || 'Preparing…'
                  : fatal
                    ? "Sample data didn't load"
                    : failed.length
                      ? `Finished with ${failed.length} problem${failed.length === 1 ? '' : 's'}`
                      : `Sample data ready in ${projectKey}`}
              </strong>
              <span className="muted small nowrap">
                {finishedCases} of {rows.length || '…'} work items, {formatElapsed(elapsed)}
              </span>
            </div>
            <ProgressBar value={pct} indeterminate={phase === 'running' && !rows.length} label="Sample data progress" />
            {projectNote && <p className="muted small">{projectNote}</p>}
            {fatal && (
              <div className="banner banner--error" role="alert">
                <span>{fatal.message}</span>
                <button type="button" className="btn btn--subtle btn--sm" onClick={() => setPhase('setup')}>
                  Change project
                </button>
              </div>
            )}
          </div>

          {rows.length > 0 && (
            <ol className="sample-rows">
              {rows.map((r) => (
                <SampleRow key={r.id} row={r} />
              ))}
            </ol>
          )}

          <div className="sample__go">
            {phase === 'running' && (
              <button type="button" className="btn btn--subtle" onClick={() => (stopRef.current = true)}>
                Stop after current steps
              </button>
            )}
            {phase === 'done' && failed.length > 0 && !fatal && (
              <button type="button" className="btn" onClick={() => install({ onlyFailed: true })}>
                Retry {failed.length} unfinished
              </button>
            )}
            {phase === 'done' && !fatal && projectKey && withHistory && (
              <button type="button" className="btn btn--primary" onClick={runAudit} disabled={auditState !== 'idle'}>
                {auditState === 'waiting' ? 'Waiting for Jira search' : auditState === 'starting' ? 'Starting audit' : auditState === 'started' ? 'Audit running' : 'Run audit'}
              </button>
            )}
            {phase === 'done' && (
              <span className="muted small">
                {createdCount} loaded, {totals.skipped} already there{failed.length ? `, ${failed.length} unfinished` : ''}.
              </span>
            )}
          </div>

          {phase === 'done' && liveRows.length > 0 && (
            <div className="sample-live">
              <h3>Try a live verification</h3>
              <p className="muted small">
                Open a work item, then in the <strong>Ghostline</strong> panel select Capture after photo, or select Use the sample after photo
                and then Verify with this photo.{' '}
                {gate?.on
                  ? `Then try moving it to Done: the Done gate on ${projectKey} blocks work items that aren’t really fixed.`
                  : gate?.manual?.kind === 'pending'
                    ? `Jira is still adding the Done gate to ${projectKey}. Once it is on, moving a work item to Done is blocked until it is really fixed.`
                    : 'Moving it to Done is only blocked once the Done gate is on the workflow. Getting started shows how to add it.'}
              </p>
              <ul className="sample-live__list">
                {liveRows.map((r) => {
                  const t = scenarioTest(r.case.scenario);
                  const busy = afterBusy[r.id];
                  return (
                    <li key={r.id} className="sample-live__item">
                      <IssueKey issueKey={r.issueKey} />
                      <span className="sample-live__summary">{r.case.meta.summary}</span>
                      {t && (
                        <span className="pill pill--sm" title={t.sentence}>
                          Tests: {t.short}
                        </span>
                      )}
                      <span className="sample-live__actions">
                        <button type="button" className="btn btn--sm" onClick={(e) => openIssue(r.issueKey, e)}>
                          Open
                        </button>
                        {r.case.after && (
                          <button type="button" className="btn btn--subtle btn--sm" disabled={Boolean(busy)} onClick={() => attachSampleAfter(r)}>
                            {busy === 'busy' ? 'Attaching…' : busy === 'done' ? 'After photo attached' : 'Attach sample after photo'}
                          </button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {phase === 'done' && !fatal && projectKey && liveRows.length > 0 && (
            // A reset deletes the attached after photos, so the attach buttons of the samples it reset come back.
            // A sample it skipped (still being verified) keeps its photo, and an attach in flight stays busy.
            <SampleReset
              projectKey={projectKey}
              toast={toast}
              onReset={(keys) =>
                setAfterBusy((b) =>
                  Object.fromEntries(Object.entries(b).filter(([id, v]) => v === 'busy' || !liveRows.some((r) => r.id === id && keys.includes(r.issueKey)))),
                )
              }
            />
          )}
        </>
      )}
    </section>
  );
}

function ScenarioLegend({ cases }) {
  const tally = new Map();
  for (const c of cases) tally.set(c.scenario, (tally.get(c.scenario) || 0) + 1);
  return (
    <div className="sample-legend" role="group" aria-label="What the sample set contains">
      {[...tally.entries()].map(([s, n]) => {
        const t = scenarioTest(s);
        return (
          <span key={s} className="pill pill--sm" title={t?.sentence}>
            Tests: {t?.short || 'sample'} ({n})
          </span>
        );
      })}
    </div>
  );
}

const ROW_STATE_WORD = { ok: 'Done', skipped: 'Already there', error: 'Failed', stopped: 'Stopped', pending: 'Waiting' };

function SampleRow({ row }) {
  const t = scenarioTest(row.case.scenario);
  const icon =
    row.state === 'running' ? (
      <Spinner label="Working" />
    ) : (
      <span className={`sample-dot sample-dot--${row.state}`} role="img" aria-label={ROW_STATE_WORD[row.state] || row.state}>
        {row.state === 'ok' || row.state === 'skipped' ? '✓' : row.state === 'error' ? '!' : row.state === 'stopped' ? '–' : ''}
      </span>
    );
  return (
    <li className={`sample-row sample-row--${row.state}`}>
      <span className="sample-row__icon">{icon}</span>
      <span className="sample-row__key">{row.issueKey ? <IssueKey issueKey={row.issueKey} /> : <span className="muted small" role="img" aria-label="Key not assigned yet">–</span>}</span>
      <span className="sample-row__summary">
        {row.case.meta.summary}
        {row.error && <span className="sample-row__error">{row.error}</span>}
        {row.warning && <span className="sample-row__warning">{row.warning}</span>}
      </span>
      <span className="sample-row__kind muted small">{row.case.kind === 'history' ? 'closed' : 'open'}</span>
      <span className="pill pill--sm" title={t?.sentence}>
        Tests: {t?.short || 'sample'}
      </span>
      <span className="sample-row__note muted small">
        {row.state === 'running' || row.state === 'pending' ? `${row.note}${row.steps.length ? ` (${row.done.length}/${row.steps.length})` : ''}` : row.note}
      </span>
    </li>
  );
}
