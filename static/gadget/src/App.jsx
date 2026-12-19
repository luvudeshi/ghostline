import React, { useCallback, useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { api, DEFAULT_DAYS } from './api.js';
import { FixRateView } from './components/FixRateView.jsx';
import { ConfigForm } from './components/ConfigForm.jsx';
import { DraftPair } from './components/DraftPair.jsx';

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
      .catch((e) => setCtxError(e?.message || 'Could not read the gadget context.'));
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

function ViewMode({ projectKey, days }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!projectKey) return;
    setLoading(true);
    setError(null);
    try {
      setData(await api.getFixRate(projectKey, days));
    } catch (e) {
      setError(e?.message || 'Could not load the fix rate.');
    } finally {
      setLoading(false);
    }
  }, [projectKey, days]);

  useEffect(() => {
    load();
  }, [load]);

  if (!projectKey) {
    return (
      <div className="state state--setup">
        <h2>Choose a project to measure</h2>
        <DraftPair dimension />
        <p>Pick a project and this measures how many work items closed as Done really show the fix.</p>
        <p className="state__hint">Open the gadget menu and choose Configure.</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="state state--error" role="alert">
        <div className="note">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="note__glyph">
            <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
          </svg>
          <p>
            Fix rate didn't load. {error}
          </p>
          <button type="button" className="btn" onClick={load}>Try again</button>
        </div>
        <div className="state__ghost">
          <DraftPair />
        </div>
      </div>
    );
  }
  if (!data) return <Skeleton />;
  return <FixRateView data={data} refreshing={loading} onRefresh={load} />;
}

function Skeleton() {
  return (
    <div className="fr" aria-busy="true" aria-label="Loading fix rate">
      <header className="fr__head">
        <span className="fr__scope fr__scope--loading">Loading the fix rate</span>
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
