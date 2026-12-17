import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import './TeamworkGraphStatus.css';

async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new Error(e?.message || 'Could not reach Ghostline.');
  }
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

function ago(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/**
 * Teamwork Graph strip: shows whether proof-of-fix evidence is flowing into the Teamwork Graph
 * (so Rovo Search / Chat / agents can use it) and lets a manager publish a project's existing verdicts.
 * Renders nothing if the resolver is unavailable: it is an enhancement, never a blocker.
 */
export function TeamworkGraphStatus({ projectKey, toast }) {
  const [status, setStatus] = useState(null);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await call('getGraphStatus', {}));
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const publish = async () => {
    if (!projectKey || busy) return;
    setBusy(true);
    try {
      const r = await call('publishEvidenceToGraph', { projectKey });
      const more = r?.truncated ? ' More verdicts remain: publish again.' : '';
      const failed = r?.failed ? ` ${r.failed} rejected.` : '';
      const restricted = r?.restricted ? ` ${r.restricted} under issue security kept out of the graph.` : '';
      const resumed = r?.resumedFrom ? ` (continued after the ${r.resumedFrom} newest)` : '';
      toast?.(r?.failed ? 'error' : 'success', `Published ${r?.published ?? 0} of ${r?.total ?? 0} ${projectKey} verdicts to the Teamwork Graph${resumed}.${failed}${restricted}${more}`);
    } catch (e) {
      toast?.('error', e.message);
    } finally {
      setBusy(false);
      load();
    }
  };

  if (unavailable || !status) return null;

  if (!status.connected) {
    return (
      <div className="twg twg--off" role="note">
        <span className="twg__dot" aria-hidden="true" />
        <span>
          <strong>Teamwork Graph: not connected.</strong> Connect it so Rovo Search, Chat and agents can find proof-of-fix evidence next to each work
          item. A site admin opens <em>Atlassian Administration → Apps → Connected apps → Ghostline → Connections</em> and selects <em>Connect</em>.
        </span>
        <button type="button" className="btn btn--subtle btn--sm" onClick={load}>
          Check again
        </button>
      </div>
    );
  }

  const last = ago(status.lastPublishedAt);
  const bf = status.lastBackfill;
  const bfAgo = bf ? ago(bf.at) : null;
  return (
    <div className="twg twg--on" role="status">
      <span className="twg__dot" aria-hidden="true" />
      <span>
        <strong>Teamwork Graph: connected</strong>
        {status.connectionName ? ` (${status.connectionName})` : ''}. Every verdict is published as proof-of-fix evidence on its work item
        {last ? `; last published ${last}${status.lastIssueKey ? ` (${status.lastIssueKey})` : ''}` : ''}.
        {status.lastError && Date.parse(status.lastErrorAt || 0) > Date.parse(status.lastPublishedAt || 0) && (
          <span className="twg__err"> Last error: {status.lastError}</span>
        )}
        {bf && (
          <span className="twg__backfill">
            {' '}
            Last bulk publish{bf.projectKey ? ` of ${bf.projectKey}` : ''}
            {bfAgo ? ` (${bfAgo})` : ''}: {bf.published ?? 0} of {bf.total ?? 0} verdicts
            {bf.failed ? `, ${bf.failed} rejected` : ''}
            {bf.restricted ? `, ${bf.restricted} under issue security kept private` : ''}.
            {bf.truncated && (
              <strong className="twg__more" role="note">
                {' '}
                More verdicts remain: publish again.
              </strong>
            )}
          </span>
        )}
      </span>
      <button type="button" className="btn btn--sm" onClick={publish} disabled={!projectKey || busy} title="Publish every existing Ghostline verdict in this project">
        {busy ? 'Publishing…' : `Publish ${projectKey || ''} verdicts`}
      </button>
    </div>
  );
}

export default TeamworkGraphStatus;
