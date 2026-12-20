import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { showFlag, view } from '@forge/bridge';
import { api } from './api.js';
import { ErrorBanner, GhostMark, LoadingBlock, Spinner, Toasts, fmtWhen } from './components/ui.jsx';
import { Glyph } from './components/Icons.jsx';
import GetStarted from './GetStarted.jsx';
import { ruleOnFrom } from './lib/gateCopy.js';
import { TitleBlock } from './components/TitleBlock.jsx';
import { EnforcementSection, ForensicsSection, ModelsSection, SetupSection, ThresholdsSection, UsageSection } from './components/sections.jsx';

const NAV = [
  { id: 'setup', label: 'Setup checklist' },
  { id: 'enforcement', label: 'Done gate' },
  { id: 'thresholds', label: 'When to ask a reviewer' },
  { id: 'forensics', label: 'Photo checks' },
  { id: 'models', label: 'Visual check' },
  { id: 'usage', label: 'Usage' },
];

/** The editable slice of the settings (what Save sends). models.live/audit: null = Forge variable / default. */
function editable(s) {
  return {
    enforcement: { ...s.enforcement, projects: [...(s.enforcement.projects || [])] },
    thresholds: { ...s.thresholds },
    models: { live: s.models?.live ?? null, audit: s.models?.audit ?? null },
  };
}

/** Sections with editable fields, and the part of the draft each one owns (for per-section Save buttons). */
const FORENSIC_KEYS = ['dhashIdentical', 'dhashReused', 'dhashRecurrence', 'gpsMaxMeters'];
const SPEND_KEYS = ['monthlyBudgetUsd', 'maxAuditItems'];
const EDITABLE_SECTIONS = {
  enforcement: (d) => d.enforcement,
  thresholds: (d) => d.thresholds.passMinConfidence,
  forensics: (d) => FORENSIC_KEYS.map((k) => d.thresholds[k]),
  models: (d) => d.models,
  usage: (d) => SPEND_KEYS.map((k) => d.thresholds[k]),
};

/** Inline Save / Discard controls (normal document flow: the admin-page iframe is sized to its content). */
function SaveControls({ saving, onSave, onDiscard, compact = false }) {
  return (
    <span className={`save-controls ${compact ? 'save-controls--compact' : ''}`}>
      {!compact && (
        <button type="button" className="btn btn--subtle" onClick={onDiscard} disabled={saving}>
          Discard
        </button>
      )}
      <button type="button" className={`btn btn--primary ${compact ? 'btn--sm' : ''}`} onClick={onSave} disabled={saving}>
        {saving && <Spinner label="Saving" />}
        {saving ? 'Saving' : 'Save changes'}
      </button>
    </span>
  );
}

function normalizeDraft(d) {
  const thresholds = Object.fromEntries(Object.entries(d.thresholds).map(([k, v]) => [k, v === '' ? v : Number(v)]));
  return { ...d, thresholds, enforcement: { ...d.enforcement, exemptLabel: String(d.enforcement.exemptLabel || '').trim() } };
}

/** Client-side mirror of src/settings.js validation, keyed by field for inline messages. */
export function validateDraft(d, limits) {
  const errors = {};
  for (const [k, [min, max]] of Object.entries(limits || {})) {
    const v = d.thresholds[k];
    if (v === '' || !Number.isInteger(Number(v)) || Number(v) < min || Number(v) > max) errors[k] = `Enter a whole number from ${min} to ${max}.`;
  }
  if (!errors.dhashIdentical && !errors.dhashReused && Number(d.thresholds.dhashIdentical) > Number(d.thresholds.dhashReused)) {
    errors.dhashIdentical = 'Must not be larger than the reused-photo distance.';
  }
  if (!d.enforcement.allProjects && !d.enforcement.projects.length) errors.projects = 'Select at least one project, or enforce all projects.';
  if (!/^[^\s,]{1,255}$/.test(String(d.enforcement.exemptLabel || '').trim())) errors.exemptLabel = 'Use 1–255 characters without spaces or commas.';
  return errors;
}

/** Map server validation messages onto fields (anything unmatched shows in the save bar). */
function serverErrorsToFields(messages = []) {
  const out = {};
  const keys = ['passMinConfidence', 'dhashIdentical', 'dhashReused', 'dhashRecurrence', 'gpsMaxMeters', 'monthlyBudgetUsd', 'maxAuditItems', 'uncertainPolicy'];
  for (const msg of messages) {
    const k = keys.find((key) => msg.includes(key));
    if (k) out[k] = msg;
    else if (/project/i.test(msg)) out.projects = msg;
    else if (/exempt label/i.test(msg)) out.exemptLabel = msg;
    else out._form = out._form ? `${out._form} ${msg}` : msg;
  }
  return out;
}

function Settings() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  // One save at a time: the host flag's Save stays clickable while a save runs, and a second save would
  // send the same updatedAt and come back as a false "changed elsewhere" conflict.
  const savingRef = useRef(false);
  const [serverErrors, setServerErrors] = useState({});
  const [showErrors, setShowErrors] = useState(false);
  const [projects, setProjects] = useState(null);
  const [projectsError, setProjectsError] = useState(null);
  const [usage, setUsage] = useState(null);
  const [usageError, setUsageError] = useState(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [setup, setSetup] = useState(null);
  const [setupError, setSetupError] = useState(null);
  const [setupChecking, setSetupChecking] = useState(false);
  const [conn, setConn] = useState({ result: null, testing: false });
  const [active, setActive] = useState(NAV[0].id);
  const [conflict, setConflict] = useState(null);
  const [toasts, setToasts] = useState([]);
  const toastId = useRef(0);

  const toast = useCallback((tone, text) => {
    toastId.current += 1;
    const id = toastId.current;
    try {
      showFlag({ id: `ghostline-admin-${id}`, title: text, type: tone === 'error' ? 'error' : tone === 'success' ? 'success' : 'info', isAutoDismiss: tone !== 'error' });
    } catch {
      setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    }
  }, []);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const r = await api.getSettings();
      setData(r);
      setDraft(editable(r.settings));
      setConflict(null);
    } catch (e) {
      setLoadError(e);
    }
  }, []);
  const loadUsage = useCallback(async () => {
    setUsageError(null);
    setUsageLoading(true);
    try {
      setUsage(await api.getUsage());
    } catch (e) {
      setUsageError(e);
    } finally {
      setUsageLoading(false);
    }
  }, []);
  // Keeps the previous rows on screen while re-checking, so each row can resolve in place.
  const loadSetup = useCallback(async () => {
    setSetupError(null);
    setSetupChecking(true);
    try {
      setSetup(await api.getSetupStatus());
    } catch (e) {
      setSetupError(e);
    } finally {
      setSetupChecking(false);
    }
  }, []);
  const loadProjects = useCallback(async () => {
    setProjectsError(null);
    setProjects(null); // a retry shows "Loading projects" again
    try {
      setProjects((await api.listProjects()).filter((p) => p && p.key));
    } catch (e) {
      setProjectsError(e);
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  const forbidden = loadError?.code === 'forbidden';
  useEffect(() => {
    if (!data) return;
    loadProjects();
    loadUsage();
    loadSetup();
  }, [data != null, loadProjects, loadUsage, loadSetup]); // eslint-disable-line react-hooks/exhaustive-deps

  // Highlight the section in view (when the iframe scrolls itself; inside Jira it is auto-sized).
  useEffect(() => {
    if (!data) return undefined;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const line = Math.min(160, window.innerHeight * 0.3);
        let current = NAV[0].id;
        for (const n of NAV) {
          const el = document.getElementById(n.id);
          if (el && el.getBoundingClientRect().top <= line) current = n.id;
        }
        const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
        setActive(atBottom ? NAV[NAV.length - 1].id : current);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
  }, [data]);

  const saved = data ? editable(data.settings) : null;
  const dirty = useMemo(() => Boolean(draft && saved && JSON.stringify(normalizeDraft(draft)) !== JSON.stringify(normalizeDraft(saved))), [draft, saved]);
  const dirtySections = useMemo(() => {
    if (!dirty) return {};
    const a = normalizeDraft(draft);
    const b = normalizeDraft(saved);
    return Object.fromEntries(Object.entries(EDITABLE_SECTIONS).map(([id, pick]) => [id, JSON.stringify(pick(a)) !== JSON.stringify(pick(b))]));
  }, [dirty, draft, saved]);
  const clientErrors = useMemo(() => (draft && data ? validateDraft(draft, data.limits) : {}), [draft, data]);
  const errors = showErrors ? { ...clientErrors, ...serverErrors } : serverErrors;
  const errorCount = Object.keys(clientErrors).length;

  const editDraft = useCallback((fn) => {
    setServerErrors({});
    setDraft(fn);
  }, []);

  const save = async () => {
    setShowErrors(true);
    if (Object.keys(clientErrors).length) {
      toast('error', 'Changes not saved. Fix the marked fields first. Your edits are still here.');
      // Take the admin to the first field that needs a fix (inputs carry aria-invalid once errors show).
      requestAnimationFrame(() => {
        const el = document.querySelector('[aria-invalid="true"]');
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          el.focus({ preventScroll: true });
        }
      });
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const r = await api.saveSettings(normalizeDraft(draft), data.settings.updatedAt ?? null);
      setData((d) => ({ ...d, settings: r.settings, effectiveModels: r.effectiveModels || d.effectiveModels }));
      setDraft(editable(r.settings));
      setServerErrors({});
      setShowErrors(false);
      setConflict(null);
      toast('success', 'Changes saved');
    } catch (e) {
      if (e.code === 'conflict') setConflict(e.message);
      if (e.errors) setServerErrors(serverErrorsToFields(e.errors));
      toast('error', `Changes not saved: ${e.message} Your edits are still here.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const discard = () => {
    setDraft(editable(data.settings));
    setServerErrors({});
    setShowErrors(false);
  };

  // Inside Jira the page is not scrolled by its own window, so a bottom-fixed bar can sit far below
  // the viewport. Besides the inline controls, raise one host flag (always on screen) while there
  // are unsaved changes, with Save / Discard actions; close it when the page is clean again.
  const saveRef = useRef(save);
  const discardRef = useRef(discard);
  saveRef.current = save;
  discardRef.current = discard;
  const flagRef = useRef(null);
  useEffect(() => {
    if (dirty && !flagRef.current) {
      try {
        flagRef.current = showFlag({
          id: 'ghostline-admin-unsaved',
          title: 'Unsaved Ghostline settings',
          description: 'Your changes are not saved yet.',
          type: 'warning',
          isAutoDismiss: false,
          actions: [
            { text: 'Save changes', onClick: () => saveRef.current() },
            { text: 'Discard', onClick: () => discardRef.current() },
          ],
        });
      } catch {
        flagRef.current = null; // local preview without the bridge: the inline bar is enough
      }
    } else if (!dirty && flagRef.current) {
      flagRef.current.close?.().catch?.(() => {});
      flagRef.current = null;
    }
  }, [dirty]);
  useEffect(
    () => () => {
      flagRef.current?.close?.().catch?.(() => {});
    },
    [],
  );
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const dirtyLabels = Object.entries(dirtySections)
    .filter(([, on]) => on)
    .map(([id]) => NAV.find((n) => n.id === id)?.label)
    .filter(Boolean)
    .join(', ');
  const sectionSave = (id) => (dirtySections[id] ? <SaveControls compact saving={saving} onSave={save} onDiscard={discard} /> : null);

  const jump = (id, e) => {
    e.preventDefault();
    setActive(id);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  // Test connection (lives on the API key row of the setup checklist; the title block reports it too).
  const testConnection = async () => {
    setConn((c) => ({ ...c, testing: true }));
    try {
      const r = await api.testConnection();
      setConn({ result: r, testing: false });
      toast(r.ok ? 'success' : 'error', r.ok ? 'Connected to Claude' : r.message || 'Claude is not reachable');
    } catch (e) {
      setConn({ result: { ok: false, keyConfigured: data?.apiKeyConfigured, checks: [], message: e.message, checkedAt: new Date().toISOString() }, testing: false });
    }
  };

  // Checks Ghostline can confirm by itself (the Rovo / MCP switch is always checked by hand).
  const autoChecks = setup ? ['apiKey', 'validator', 'sampleData'].map((k) => setup.items?.[k]?.ok) : null;
  const setupDone = autoChecks ? autoChecks.filter((x) => x === true).length : null;
  const setupTotal = autoChecks ? autoChecks.length : null;
  // Whether a published workflow carries the Done gate rule (null until setup loads): nothing is blocked without it.
  const ruleOn = ruleOnFrom(setup);

  if (forbidden) {
    return (
      <div className="app app--narrow">
        <div className="empty hero">
          <GhostMark size={32} />
          <h1 className="empty__title">Ghostline settings are for Jira admins</h1>
          <p className="empty__body">
            Ask a Jira administrator to change where Ghostline blocks Done. You can still verify fixes in the Ghostline panel on work items and see results on the Ghostline
            Audit page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="hero">
        <header className="masthead">
          <p className="hero__brand" aria-hidden="true">
            <GhostMark size={22} />
            <span className="gl-wordmark"><span className="gl-wordmark__word">Ghostline</span></span>
            <span className="hero__screen">Settings</span>
          </p>
          <h1 className="masthead__title">Ghostline settings</h1>
          <p className="masthead__lede">
            Set where Ghostline blocks Done, how sure it must be before it passes a fix on its own, and which Claude model checks the photos.
          </p>
          {dirty ? (
            <div className="savebar" role="region" aria-label="Unsaved changes" aria-live="polite">
              <Glyph tone="review" />
              <p className="savebar__msg">
                <strong>Unsaved changes</strong>
                {dirtyLabels && <span> in {dirtyLabels}.</span>}
                {showErrors && errorCount > 0 && (
                  <span className="savebar__err"> {errorCount === 1 ? '1 field needs' : `${errorCount} fields need`} a fix.</span>
                )}
                {serverErrors._form && !conflict && <span className="savebar__err"> {serverErrors._form}</span>}
              </p>
              <SaveControls saving={saving} onSave={save} onDiscard={discard} />
            </div>
          ) : (
            data && (
              <>
                {data.settings?.updatedAt && <p className="masthead__saved">Saved {fmtWhen(data.settings.updatedAt)}</p>}
                {/* Narrow pages stack the save bar under the lede: keep its space while the form is clean, so the
                    first edit doesn't push the field being typed into down. Only the saved line shows. */}
                <div className="savebar savebar--idle">
                  <Glyph tone="review" />
                  <p className="savebar__msg">{data.settings?.updatedAt && <span className="masthead__saved">Saved {fmtWhen(data.settings.updatedAt)}</span>}</p>
                  <span className="savebar__slot" aria-hidden="true" inert>
                    <SaveControls saving={false} onSave={save} onDiscard={discard} />
                  </span>
                </div>
              </>
            )
          )}
        </header>
        {data && draft && <TitleBlock draft={draft} saved={saved} data={data} setup={setup} setupError={setupError} conn={conn} ruleOn={ruleOn} />}
      </div>

      {conflict && (
        <div className="notice notice--review" role="alert">
          <Glyph tone="review" />
          <p className="notice__text">
            <strong>Settings changed elsewhere.</strong> {conflict}
          </p>
          <button type="button" className="btn btn--sm" onClick={load}>
            Load latest settings
          </button>
        </div>
      )}

      <ErrorBanner error={loadError} onRetry={load} />

      {!data || !draft ? (
        !loadError && <LoadingBlock label="Loading settings" />
      ) : (
        <>
          <div className="layout">
            <nav className="sidenav" aria-label="Settings sections">
              <ul>
                {NAV.map((n) => (
                  <li key={n.id}>
                    <a
                      href={`#${n.id}`}
                      className={`sidenav__link ${active === n.id ? 'is-on' : ''}`}
                      onClick={(e) => jump(n.id, e)}
                      aria-current={active === n.id ? 'true' : undefined}
                    >
                      <span>{n.label}</span>
                      {n.id === 'setup' && setupTotal != null && (
                        <span className={`sidenav__count ${setupDone === setupTotal ? 'is-done' : ''}`} data-gl-numeric>
                          {setupDone} of {setupTotal}
                        </span>
                      )}
                      {dirtySections[n.id] && <span className="sidenav__dirty">Not saved</span>}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <main className="content">
              <SetupSection setup={setup} setupError={setupError} checking={setupChecking} onReload={loadSetup} data={data} conn={conn} onTest={testConnection} />
              <EnforcementSection
                draft={draft}
                setDraft={editDraft}
                data={data}
                projects={projects}
                projectsError={projectsError}
                onReloadProjects={loadProjects}
                ruleOn={ruleOn}
                errors={errors}
                aside={sectionSave('enforcement')}
              />
              <ThresholdsSection
                draft={draft}
                setDraft={editDraft}
                data={data}
                projects={projects}
                savedPassMin={data.settings.thresholds.passMinConfidence}
                errors={errors}
                toast={toast}
                aside={sectionSave('thresholds')}
              />
              <ForensicsSection draft={draft} setDraft={editDraft} data={data} errors={errors} aside={sectionSave('forensics')} />
              <ModelsSection draft={draft} setDraft={editDraft} data={data} aside={sectionSave('models')} />
              <UsageSection
                usage={usage}
                usageError={usageError}
                loading={usageLoading}
                onReload={loadUsage}
                modelOptions={data.modelOptions}
                draft={draft}
                setDraft={editDraft}
                data={data}
                errors={errors}
                saveAside={sectionSave('usage')}
              />
              <p className="foot">
                <span className="foot__mark">
                  <GhostMark size={16} />
                  Ghostline
                </span>
                <span>Settings apply to new verifications and workflow checks within about a minute. Verdicts already on work items don’t change.</span>
              </p>
            </main>
          </div>
        </>
      )}

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

/** One bundle serves two modules: the Get started page (manifest key ghostline-get-started) or the settings page. */
export default function App() {
  const [moduleKey, setModuleKey] = useState(null);
  useEffect(() => {
    view.getContext().then((c) => setModuleKey(c?.moduleKey || ''), () => setModuleKey(''));
  }, []);
  if (moduleKey === null) return <LoadingBlock label="Loading" />;
  return moduleKey === 'ghostline-get-started' ? <GetStarted /> : <Settings />;
}
