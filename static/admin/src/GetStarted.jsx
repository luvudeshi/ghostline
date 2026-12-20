import React, { useCallback, useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api, openUrl } from './api.js';
import { ErrorBanner, GhostMark, LoadingBlock } from './components/ui.jsx';
import { SetupSection } from './components/sections.jsx';
import { tourAction } from './lib/getStarted.js';

/** The Ghostline Audit page (manifest jira:globalPage key), opened on its getting-started guide; '?guide=sample' also opens the sample data loader. */
const AUDIT_PAGE = { target: 'module', moduleKey: 'ghostline-audit' };
const SETTINGS_PAGE = { target: 'module', moduleKey: 'ghostline-admin' };

const LEGAL_LINKS = [
  ['Privacy', 'https://github.com/luvudeshi/ghostline/blob/main/docs/legal/PRIVACY.md'],
  ['Terms', 'https://github.com/luvudeshi/ghostline/blob/main/docs/legal/TERMS.md'],
  ['Support', 'https://github.com/luvudeshi/ghostline/issues'],
];

const go = (target) => router.navigate(target).catch(() => router.open(target).catch(() => {}));

/** Shown by Manage apps > Ghostline > Get started (manifest useAsGetStarted): what Ghostline does, setup state, and the tour. */
export default function GetStarted() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [setup, setSetup] = useState(null);
  const [setupError, setSetupError] = useState(null);
  const [checking, setChecking] = useState(false);
  const [conn, setConn] = useState({ result: null, testing: false });

  const loadSetup = useCallback(async () => {
    setSetupError(null);
    setChecking(true);
    try {
      setSetup(await api.getSetupStatus());
    } catch (e) {
      setSetupError(e);
    } finally {
      setChecking(false);
    }
  }, []);
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setData(await api.getSettings());
      loadSetup();
    } catch (e) {
      setLoadError(e);
    }
  }, [loadSetup]);
  useEffect(() => {
    load();
  }, [load]);

  const testConnection = async () => {
    setConn((c) => ({ ...c, testing: true }));
    try {
      setConn({ result: await api.testConnection(), testing: false });
    } catch (e) {
      setConn({ result: { ok: false, keyConfigured: data?.apiKeyConfigured, checks: [], message: e.message, checkedAt: new Date().toISOString() }, testing: false });
    }
  };

  const tour = tourAction(setup);

  return (
    <div className="app app--getstarted">
      <header className="masthead hero">
        <p className="hero__brand" aria-hidden="true">
          <GhostMark size={22} />
          <span className="gl-wordmark"><span className="gl-wordmark__word">Ghostline</span></span>
          <span className="hero__screen">Get started</span>
        </p>
        <h1 className="masthead__title">Get started with Ghostline</h1>
        <p className="masthead__lede">
          Ghostline checks that a closed repair really is fixed, by comparing the before and after photos on the work item.
        </p>
        <div className="getstarted__actions">
          <button type="button" className="btn btn--primary" onClick={() => go({ ...AUDIT_PAGE, path: tour.path })}>
            {tour.label}
          </button>
          <button type="button" className="btn btn--link" onClick={() => go(SETTINGS_PAGE)}>
            Ghostline settings
          </button>
        </div>
      </header>
      <ErrorBanner error={loadError} onRetry={load} />
      {!data ? (
        !loadError && <LoadingBlock label="Loading setup" />
      ) : (
        <SetupSection setup={setup} setupError={setupError} checking={checking} onReload={loadSetup} data={data} conn={conn} onTest={testConnection} />
      )}
      <p className="foot">
        <span className="foot__mark">
          <GhostMark size={16} />
          Ghostline
        </span>
        <span className="foot__links">
          {LEGAL_LINKS.map(([label, url]) => (
            <a key={label} href={url} onClick={(e) => openUrl(url, e)} target="_blank" rel="noreferrer">
              {label}
            </a>
          ))}
        </span>
      </p>
    </div>
  );
}
