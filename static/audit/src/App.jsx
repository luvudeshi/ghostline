import React, { useCallback, useEffect, useRef, useState } from 'react';
import { showFlag } from '@forge/bridge';
import { api } from './lib/api.js';
import { AuditTab } from './components/AuditTab.jsx';
import { ReviewTab } from './components/ReviewTab.jsx';
import { CalibrationTab } from './components/CalibrationTab.jsx';
import { ErrorBanner, GhostMark, LoadingBlock, Spinner, Toasts } from './components/ui.jsx';
import { SampleDataInstaller } from './components/SampleDataInstaller.jsx';
import { FirstRunGuide, useFirstRun } from './components/FirstRunGuide.jsx';
import { guideRequest } from './lib/firstRun.js';
import { TeamworkGraphStatus } from './components/TeamworkGraphStatus.jsx';
import { TrayIcon } from './components/Icons.jsx';
import { ProjectKeyForm } from './components/ProjectKeyForm.jsx';
import { addMissingProjects, linkNotice, withProject } from './lib/projects.js';
import { buildSearch, parseRoute } from './lib/route.js';
import { openRouteHistory } from './lib/routeHistory.js';
import { onPageShown } from './lib/pageShown.js';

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
  // The list was cut at 500 projects, and why a project named by a link could not be opened.
  const [projectsCut, setProjectsCut] = useState(false);
  const [projectNotice, setProjectNotice] = useState(null);
  const [projectKey, setProjectKey] = useState(null);
  const [tab, setTab] = useState('audit');
  // Audit list filters live here so they can travel in the page route (deep links from the dashboard gadget).
  const [verdictFilter, setVerdictFilter] = useState('all');
  const [assignee, setAssignee] = useState(null);
  const [revealList, setRevealList] = useState(0);
  const [linkDays, setLinkDays] = useState(null); // the period the gadget's link asked for
  const historyRef = useRef(null);
  const routeProject = useRef(null);
  const lastSearch = useRef(null);
  const projectRef = useRef(null);
  projectRef.current = projectKey;
  const [reviewCount, setReviewCount] = useState(null);
  const [calibrationVisits, setCalibrationVisits] = useState(0);
  const [toasts, setToasts] = useState([]);
  const [sampleOpen, setSampleOpen] = useState(false);
  const [auditNonce, setAuditNonce] = useState(0);
  // Bumped after a review decision is saved, and when the Audit tab is shown again: the audit reloads in place.
  const [reviewsSaved, setReviewsSaved] = useState(0);
  // Bumped when the Review queue tab is opened, an audit starts or finishes, or the page is shown again: the queue
  // (and its tab count) reloads, since an audit or a check in a work item changes it while the tab is hidden.
  const [reviewNonce, setReviewNonce] = useState(0);
  const bumpReview = useCallback(() => setReviewNonce((n) => n + 1), []);
  const shownTab = useRef(null);
  // Getting started guide (first run): shown by itself on a site with nothing audited, or when asked for.
  const [guideForced, setGuideForced] = useState(false);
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
      const { projects: page, truncated } = await api.listProjects();
      const stored = readStored();
      const wanted = routeProject.current;
      // The link's project is always looked up; the others can only be missing when the list was cut.
      const { projects: list, failed } = await addMissingProjects(
        page.filter((p) => p && p.key),
        [wanted, ...(truncated ? [projectRef.current, stored] : [])],
        api.findProject,
      );
      setProjects(list);
      setProjectsCut(truncated);
      const pick = list.find((p) => p.key === wanted) || list.find((p) => p.key === stored) || list.find((p) => p.key === 'FAC') || list[0];
      setProjectKey((cur) => cur || pick?.key || null);
      if (failed[wanted]) {
        setProjectNotice(linkNotice(wanted, failed, pick));
        routeProject.current = null;
      }
    } catch (e) {
      setProjectsError(e);
      setProjects([]);
    }
  }, []);

  const selectTab = useCallback((id) => {
    if (id === 'audit' && shownTab.current && shownTab.current !== 'audit') setReviewsSaved((n) => n + 1);
    shownTab.current = id;
    setTab(id);
    if (id === 'calibration') setCalibrationVisits((n) => n + 1);
    if (id === 'review') setReviewNonce((n) => n + 1);
  }, []);

  // Coming back to this browser tab (a guide link opened a work item in a new tab, where the fix was checked):
  // re-read the guide, the audit and the review queue so they say what is true now.
  useEffect(
    () =>
      onPageShown(document, () => {
        setReviewsSaved((n) => n + 1);
        setReviewNonce((n) => n + 1);
      }),
    [],
  );
  useEffect(() => {
    if (auditNonce) setReviewNonce((n) => n + 1);
  }, [auditNonce]);

  /** Applies a route (from a deep link, or back/forward): project, filters and tab. A missing project keeps the current one. */
  const applyRoute = useCallback(
    (r, { initial = false } = {}) => {
      if (r.project) {
        routeProject.current = r.project;
        setProjectKey((cur) => (initial ? cur : r.project));
      }
      setVerdictFilter(r.status);
      setAssignee(r.assignee);
      if (r.days) setLinkDays(r.days);
      selectTab(r.tab);
      if (r.tab === 'audit' && (r.assignee || (r.status !== 'all' && r.status !== 'fail'))) setRevealList((n) => n + 1);
    },
    [selectTab],
  );

  // Read the route first (it may name the project), then load projects; then follow back/forward.
  useEffect(() => {
    let off = () => {};
    let alive = true;
    (async () => {
      const history = await openRouteHistory();
      if (!alive) return;
      historyRef.current = history;
      applyRoute(parseRoute(history.initialSearch), { initial: true });
      // The issue panel's "Load sample data" link lands here with ?guide=sample.
      const ask = guideRequest(history.initialSearch);
      if (ask) setGuideForced(true);
      if (ask === 'sample') setSampleOpen(true);
      await loadProjects();
      if (!alive) return;
      off = history.listen((search) => {
        const r = parseRoute(search);
        // What the page will show once the route is applied. Equal to the last write: our own push echoing back.
        const shown = buildSearch({ ...r, project: r.project || projectRef.current });
        if (shown === lastSearch.current) return;
        lastSearch.current = shown;
        applyRoute(r);
      });
    })();
    return () => {
      alive = false;
      off();
    };
  }, [applyRoute, loadProjects]);

  // Write the route when the user changes what is showing, so back/forward and the URL follow along. The first
  // write replaces the entry (it only spells out the defaults); later ones push.
  useEffect(() => {
    const history = historyRef.current;
    if (!history || !projectKey) return;
    const search = buildSearch({ project: projectKey, assignee, status: verdictFilter, tab });
    if (search === lastSearch.current) return;
    const first = lastSearch.current === null;
    lastSearch.current = search;
    if (first) history.replace(search);
    else history.push(search);
  }, [projectKey, assignee, verdictFilter, tab]);

  const chooseProject = (key) => {
    if (key !== projectKey) {
      setVerdictFilter('all');
      setAssignee(null);
      setLinkDays(null);
    }
    setProjectKey(key);
    setProjectNotice(null);
    writeStored(key);
  };

  const openByKey = async (key) => {
    const found = await api.findProject(key);
    setProjects((list) => withProject(list || [], found));
    chooseProject(found.key);
  };

  const project = projects?.find((p) => p.key === projectKey);
  const guide = useFirstRun({ projectKey, projects, reloadToken: `${auditNonce}:${sampleOpen}:${reviewsSaved}`, forced: guideForced });
  const guideShown = !sampleOpen && guide.mode !== 'hidden' && guide.mode !== 'pending';
  // The guide replaces the empty dashboard until there is an audit to show; wait for it before drawing either.
  const showAudit = guide.mode !== 'landing' && guide.mode !== 'pending';
  const hideGuide = () => {
    setGuideForced(false);
    guide.hide();
  };

  return (
    <div className="app">
      <div className="hero">
      <header className="masthead">
        <h1 className="wordmark">
          <GhostMark />
          <span className="gl-wordmark"><span className="gl-wordmark__word">Ghostline</span></span>
          <span className="wordmark__screen"> Audit</span>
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
          {projectsCut && <ProjectKeyForm onOpen={openByKey} />}
          {guide.mode === 'hidden' && (
            <button
              type="button"
              className="btn btn--subtle"
              onClick={() => {
                guide.unhide();
                setGuideForced(true);
                selectTab('audit');
              }}
            >
              Getting started
            </button>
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
      </div>

      <ErrorBanner error={projectsError} onRetry={loadProjects} what="Projects" />
      {projectNotice && (
        <div className="banner banner--error" role="status">
          <span className="banner__text">{projectNotice}</span>
        </div>
      )}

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
          {guideShown && (
            <FirstRunGuide
              mode={guide.mode}
              info={guide.info}
              derived={guide.derived}
              suggestions={guide.suggestions}
              gate={guide.gate}
              projectName={project?.name}
              sampleName={projects?.find((p) => p.key === guide.info.sampleKey)?.name}
              toast={toast}
              onOpenSample={() => setSampleOpen(true)}
              onAuditStarted={(key) => {
                chooseProject(key);
                selectTab('audit');
                setAuditNonce((n) => n + 1);
              }}
              onShowSampleAudit={(key) => {
                chooseProject(key);
                selectTab('audit');
              }}
              onHide={hideGuide}
              onShowAll={() => setGuideForced(true)}
            />
          )}
          {guide.mode === 'pending' && !sampleOpen && <LoadingBlock label="Loading the audit" />}
          {showAudit && (
            <AuditTab
              key={auditNonce}
              projectKey={projectKey}
              projectName={project?.name}
              toast={toast}
              onOpenReview={() => selectTab('review')}
              filter={verdictFilter}
              onFilterChange={setVerdictFilter}
              assignee={assignee}
              onAssigneeChange={setAssignee}
              revealList={revealList}
              linkDays={linkDays}
              reloadToken={reviewsSaved}
              onRunFinished={bumpReview}
            />
          )}
        </section>
        <section id="panel-review" role="tabpanel" aria-labelledby="tab-review" hidden={tab !== 'review'}>
          <ReviewTab projectKey={projectKey} projects={projects || []} ready={projects !== null} toast={toast} onCountChange={setReviewCount} onDecided={() => setReviewsSaved((n) => n + 1)} reloadToken={reviewNonce} />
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
