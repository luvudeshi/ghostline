import { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { CrossIcon } from './Icons.jsx';
import { dismissTour, tourDismissed, tourNav, tourPosition, tourStops } from '../lib/sampleTour.js';
import './sample.css';

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Same tab, so the tour reads as one walk through the samples; a new tab where Jira won't navigate. */
function go(location) {
  router.navigate(location).catch(() => router.open(location).catch(() => {}));
}

/** The sample set's cases (the audit bundle's manifest, the same file "Use the sample after photo" reads). */
let stopsCache = null;
let stopsLoad = null;
function loadStops() {
  if (!stopsLoad) {
    stopsLoad = import('../../../audit/public/sample/manifest.json')
      .then((m) => (stopsCache = tourStops(m.default?.cases)))
      .catch((err) => {
        stopsLoad = null;
        throw err;
      });
  }
  return stopsLoad;
}
// Fetched while getState is still on its way (a small chunk), so on a sample work item the strip is there in
// the first frame with the rest of the panel instead of pushing it down a moment later (QA sweep: no load jumps).
loadStops().catch(() => {});

/**
 * On an open sample work item ("Load sample data"): which sample this is, what it shows, and links to the
 * previous and next one. After the last sample the link goes to the project's audit. Nothing renders on
 * history items, on work items that are not samples, or once it was dismissed in this browser.
 * Without the other samples' keys (the lookup failed, or is still running) the strip shows without links.
 */
export function SampleTour({ sampleCase }) {
  const [hidden, setHidden] = useState(() => tourDismissed(storage()));
  const [loadedStops, setStops] = useState(() => stopsCache);
  const [siblings, setSiblings] = useState(null);
  const active = Boolean(sampleCase) && !hidden;

  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    loadStops().then(
      (list) => alive && setStops(list),
      () => alive && setStops([]),
    );
    api.sampleSiblings().then(
      (res) => alive && setSiblings({ projectKey: res?.projectKey || null, samples: Array.isArray(res?.samples) ? res.samples : [] }),
      () => alive && setSiblings(null),
    );
    return () => {
      alive = false;
    };
  }, [active, sampleCase]);

  if (!active) return null;
  // Usually already in the module cache by the time getState names the sample case.
  const stops = loadedStops ?? stopsCache;
  const here = tourPosition(stops, sampleCase);
  if (!here) return null;
  const nav = siblings ? tourNav(stops, sampleCase, siblings.samples) : null;
  const openIssue = (issueKey) => go({ target: 'issue', issueKey });
  const openAudit = () =>
    go({ target: 'module', moduleKey: 'ghostline-audit', path: siblings?.projectKey ? `/?project=${encodeURIComponent(siblings.projectKey)}` : '/' });

  return (
    <aside className="gl-tour" aria-label="Sample tour">
      <div className="gl-tour-text">
        <p className="gl-tour-count">
          Sample {here.number} of {here.total}
        </p>
        <p className="gl-tour-what">
          <strong>{here.label}.</strong> {here.sentence}
        </p>
      </div>
      <div className="gl-tour-nav">
        {nav?.previous ? (
          <button type="button" className="gl-link" onClick={() => openIssue(nav.previous.issueKey)}>
            Previous
          </button>
        ) : null}
        {nav?.next ? (
          <button type="button" className="gl-link" onClick={() => openIssue(nav.next.issueKey)}>
            Next sample
          </button>
        ) : nav?.atEnd ? (
          <button type="button" className="gl-link" onClick={openAudit}>
            See them all in the audit
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="gl-icon-btn gl-tour-close"
        aria-label="Hide the sample tour"
        onClick={() => {
          dismissTour(storage());
          setHidden(true);
        }}
      >
        <CrossIcon size={14} />
      </button>
    </aside>
  );
}
