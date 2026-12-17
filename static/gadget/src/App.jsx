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

  if (ctxError) return <Shell><p className="state state--error">{ctxError}</p></Shell>;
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
        <GhostMark size={36} />
        <h2>Pick a project to measure</h2>
        <p className="muted">
          Open this gadget's menu and choose <strong>Configure</strong> to select a project and window. Ghostline will
          compare Jira's "Done" rate with photo-verified fixes.
        </p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="state state--error" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--sm" onClick={load}>Try again</button>
      </div>
    );
  }
  if (!data) return <Skeleton />;
  return <FixRateView data={data} refreshing={loading} onRefresh={load} />;
}

function Skeleton() {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading fix rate">
      <div className="sk sk--title" />
      <div className="sk-row">
        <div className="sk sk--num" />
        <div className="sk sk--num" />
      </div>
      <div className="sk sk--bar" />
      <div className="sk sk--chart" />
    </div>
  );
}
