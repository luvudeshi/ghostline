import React, { useCallback, useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { api, DEFAULT_DAYS } from './api.js';
import { FixRateError, FixRateView } from './components/FixRateView.jsx';
import { ConfigForm } from './components/ConfigForm.jsx';
import { DraftPair } from './components/DraftPair.jsx';
import { Brand } from './components/GhostMark.jsx';

/**
 * Jira dashboard gadget. Jira renders the same resource in two entry points:
 *   view: the fix-rate comparison for the configured project/window
 *   edit: config form; view.submit(config) persists it as the gadget configuration
 */
export default function App() {
  const [ctx, setCtx] = useState(null);
  const [ctxError, setCtxError] = useState(null);

  useEffect(() => {
    view
      .getContext()
      .then(setCtx)
      .catch((e) => setCtxError(e?.message || "Jira didn't send this gadget's settings."));
  }, []);

  if (ctxError) {
    return (
      <Shell>
        <div className="state state--error" role="alert">
          <h2>Jira didn't load this gadget</h2>
          <p>{ctxError} Reload the dashboard to try again.</p>
        </div>
      </Shell>
    );
  }
  if (!ctx) return <Shell><Skeleton /></Shell>;

  const ext = ctx.extension ?? {};
  const config = ext.gadgetConfiguration ?? {};
  if (ext.entryPoint === 'edit') return <Shell><ConfigForm initial={config} /></Shell>;
  return (
    <Shell>
      <ViewMode projectKey={config.projectKey} days={Number(config.days) || DEFAULT_DAYS} />
    </Shell>
  );
}

function Shell({ children }) {
  return <main className="gadget">{children}</main>;
}

const AUDIT_POLL_MS = 10000;
// A run still queued/running this long after it started has likely stalled (the audit page's RUN_STALL_MS): keep
// checking in case it recovers, but slowly, since each read runs the full fix-rate search.
const AUDIT_STALL_MS = 20 * 60 * 1000;
const AUDIT_STALLED_POLL_MS = 60000;

function ViewMode({ projectKey, days }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!projectKey) return;
    setLoading(true);
    // Keep any error on screen while the retry runs (it fades in place); clear it only once data arrives.
    try {
      const d = await api.getFixRate(projectKey, days);
      setData(d);
      setError(null);
    } catch (e) {
      setError(e?.message || 'Check your connection, then try again.');
    } finally {
      setLoading(false);
    }
  }, [projectKey, days]);

  useEffect(() => {
    load();
  }, [load]);

  // While an audit runs, re-read quietly every 10s so results appear as work items are checked (the audit page polls
  // the same way). Not load(): that would dim the view every poll and one network blip would swap it for the error.
  // Each new `data` (or a failed read, via pollMiss) schedules the next read; it stops once the run is done or failed.
  const auditBusy = ['queued', 'running'].includes(data?.auditRun?.state);
  const [pollMiss, setPollMiss] = useState(0);
  useEffect(() => {
    if (!auditBusy || !projectKey) return undefined;
    let cancelled = false;
    const started = Date.parse(data?.auditRun?.startedAt ?? '');
    const stalled = Number.isFinite(started) && Date.now() - started > AUDIT_STALL_MS;
    const t = setTimeout(async () => {
      try {
        const next = await api.getFixRate(projectKey, days);
        if (!cancelled) {
          setData(next);
          // fresh data supersedes a failed manual refresh shown meanwhile
          setError(null);
        }
      } catch {
        // keep the last good data and try again next time
        if (!cancelled) setPollMiss((n) => n + 1);
      }
    }, stalled ? AUDIT_STALLED_POLL_MS : AUDIT_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [auditBusy, data, pollMiss, projectKey, days]);

  if (!projectKey) {
    return (
      <div className="state state--setup">
        <h2>Select a project to measure</h2>
        <DraftPair dimension />
        <p>Pick a project and this measures how many work items closed as Done really show the fix.</p>
        <p className="state__hint">Open the gadget menu and select Configure.</p>
      </div>
    );
  }
  if (error) return <FixRateError projectKey={projectKey} days={days} message={error} refreshing={loading} onRetry={load} />;
  if (!data) return <Skeleton />;
  return <FixRateView data={data} refreshing={loading} onRefresh={load} />;
}

function Skeleton() {
  return (
    <div className="fr" aria-busy="true">
      <header className="fr__head">
        <Brand />
        <span className="fr__scope fr__scope--loading" role="status">
          Loading the fix rate
        </span>
        <span className="icon-btn icon-btn--outline" aria-hidden="true" />
      </header>
      <div className="fr__body">
        <section className="fr__lead">
          <DraftPair />
        </section>
        {/* an empty side column keeps the lead at its loaded width */}
        <div className="fr__side" aria-hidden="true" />
      </div>
    </div>
  );
}
