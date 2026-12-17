import React, { useCallback, useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { api, DEFAULT_DAYS } from './api.js';
import { FixRateView } from './components/FixRateView.jsx';
import { ConfigForm } from './components/ConfigForm.jsx';
import { GhostMark } from './components/GhostMark.jsx';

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
      <div className="state">
        <GhostMark size={32} />
        <h2>Choose a project to measure</h2>
        <p>
          This gadget compares the work items Jira marks Done with the ones Ghostline verified from their before and
          after photos. Open the gadget menu and choose <strong>Configure</strong> to pick a project.
        </p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="state state--error" role="alert">
        <h2>Fix rate didn't load</h2>
        <p>{error}</p>
        <button type="button" className="btn" onClick={load}>Try again</button>
      </div>
    );
  }
  if (!data) return <Skeleton />;
  return <FixRateView data={data} refreshing={loading} onRefresh={load} />;
}

function Skeleton() {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading fix rate">
      <div className="sk sk--line" />
      <div className="sk-pair">
        <span className="sk-label" />
        <span className="sk sk--bar" />
        <span className="sk-label" />
        <span className="sk sk--bar" />
      </div>
    </div>
  );
}
