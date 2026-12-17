import React, { useCallback, useEffect, useRef, useState } from 'react';
import { showFlag } from '@forge/bridge';
import { api } from './lib/api.js';
import { AuditTab } from './components/AuditTab.jsx';
import { ReviewTab } from './components/ReviewTab.jsx';
import { CalibrationTab } from './components/CalibrationTab.jsx';
import { ErrorBanner, GhostMark, Spinner, Toasts } from './components/ui.jsx';
import { SampleDataCta, SampleDataInstaller } from './components/SampleDataInstaller.jsx';
import { TeamworkGraphStatus } from './components/TeamworkGraphStatus.jsx';
import { TrayIcon } from './components/Icons.jsx';

const TABS = [
  { id: 'audit', label: 'Audit' },
  { id: 'review', label: 'Review queue' },
  { id: 'calibration', label: 'Calibration' },
];
const STORAGE_KEY = 'ghostline.audit.project';

function readStored() {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
function writeStored(v) {
  try {
    window.localStorage.setItem(STORAGE_KEY, v);
  } catch {
    /* storage can be blocked in the Jira iframe; the picker still works */
  }
}

export default function App() {
  const [projects, setProjects] = useState(null);
  const [projectsError, setProjectsError] = useState(null);
  const [projectKey, setProjectKey] = useState(null);
  const [tab, setTab] = useState('audit');
  const [reviewCount, setReviewCount] = useState(null);
  const [calibrationVisits, setCalibrationVisits] = useState(0);
  const [toasts, setToasts] = useState([]);
  const [sampleOpen, setSampleOpen] = useState(false);
  const [auditNonce, setAuditNonce] = useState(0);
  const toastId = useRef(0);

  // Prefer native Jira flags (they sit in Jira's viewport, not inside our auto-sized iframe).
  const toast = useCallback((tone, text) => {
    toastId.current += 1;
    const id = toastId.current;
    try {
      showFlag({ id: `ghostline-${id}`, title: text, type: tone === 'error' ? 'error' : tone === 'success' ? 'success' : 'info', isAutoDismiss: tone !== 'error' });
    } catch {
      setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    }
  }, []);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const loadProjects = useCallback(async () => {
    setProjectsError(null);
    try {
      const list = (await api.listProjects()).filter((p) => p && p.key);
      setProjects(list);
      const stored = readStored();
      const pick = list.find((p) => p.key === stored) || list.find((p) => p.key === 'FAC') || list[0];
      setProjectKey((cur) => cur || pick?.key || null);
    } catch (e) {
      setProjectsError(e);
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const chooseProject = (key) => {
    setProjectKey(key);
    writeStored(key);
  };

  const selectTab = (id) => {
    setTab(id);
    if (id === 'calibration') setCalibrationVisits((n) => n + 1);
  };

  const project = projects?.find((p) => p.key === projectKey);

  return (
    <div className="app">
      <header className="masthead">
        <h1 className="wordmark">
          <GhostMark />
          Ghostline
          <span className="gl-visually-hidden"> audit</span>
        </h1>
        <div className="project-picker">
          <label htmlFor="project">Project</label>
          {projects === null ? (
            <Spinner label="Loading projects" />
          ) : (
            <select id="project" className="select" value={projectKey || ''} onChange={(e) => chooseProject(e.target.value)} disabled={!projects.length}>
              {!projects.length && <option value="">No projects available</option>}
              {projects.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name} ({p.key})
                </option>
              ))}
            </select>
          )}
          <button type="button" className="btn btn--subtle" onClick={() => setSampleOpen(true)}>
            <TrayIcon />
            Load sample data
          </button>
        </div>
      </header>

      <nav
        className="tabs"
        role="tablist"
        aria-label="Ghostline sections"
        onKeyDown={(e) => {
          // WAI-ARIA tabs: arrow keys move between tabs (roving tabindex), Home/End jump to the ends.
          const i = TABS.findIndex((t) => t.id === tab);
          const next =
            e.key === 'ArrowRight' ? (i + 1) % TABS.length
            : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length
            : e.key === 'Home' ? 0
            : e.key === 'End' ? TABS.length - 1
            : -1;
          if (next < 0) return;
          e.preventDefault();
          selectTab(TABS[next].id);
          document.getElementById(`tab-${TABS[next].id}`)?.focus();
        }}
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            className={`tab ${tab === t.id ? 'is-on' : ''}`}
            onClick={() => selectTab(t.id)}
          >
            {t.label}
            {t.id === 'review' && reviewCount > 0 && (
              <span className="tab__count" data-gl-numeric>
                {reviewCount}
              </span>
            )}
          </button>
        ))}
      </nav>

      <ErrorBanner error={projectsError} onRetry={loadProjects} />

      <main>
        {sampleOpen && (
          <SampleDataInstaller
            projects={projects || []}
            currentProjectKey={projectKey}
            toast={toast}
            onClose={() => setSampleOpen(false)}
            onProjectReady={(key) => {
              loadProjects();
              chooseProject(key);
            }}
            onAuditStarted={(key) => {
              chooseProject(key);
              selectTab('audit');
              setAuditNonce((n) => n + 1);
            }}
          />
        )}
        <section id="panel-audit" role="tabpanel" aria-labelledby="tab-audit" hidden={tab !== 'audit'}>
          {!sampleOpen && <SampleDataCta key={`${projectKey}:${auditNonce}`} projectKey={projectKey} projects={projects} onOpen={() => setSampleOpen(true)} />}
          <AuditTab key={auditNonce} projectKey={projectKey} projectName={project?.name} toast={toast} onOpenReview={() => selectTab('review')} />
        </section>
        <section id="panel-review" role="tabpanel" aria-labelledby="tab-review" hidden={tab !== 'review'}>
          <ReviewTab projectKey={projectKey} projects={projects || []} ready={projects !== null} toast={toast} onCountChange={setReviewCount} />
        </section>
        <section id="panel-calibration" role="tabpanel" aria-labelledby="tab-calibration" hidden={tab !== 'calibration'}>
          {tab === 'calibration' && <CalibrationTab projectKey={projectKey} projectName={project?.name} reloadToken={calibrationVisits} />}
        </section>
      </main>

      <TeamworkGraphStatus projectKey={projectKey} toast={toast} />

      <footer className="foot">
        An audit never changes a closed work item. Checked by Ghostline with photo checks and Claude vision. When it is unsure, a person decides.
      </footer>
      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
