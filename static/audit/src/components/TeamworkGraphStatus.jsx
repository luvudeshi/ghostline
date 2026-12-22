import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import './TeamworkGraphStatus.css';
import { agoWords } from './copy.js';

async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (e) {
    throw new Error(e?.message || "Couldn't reach Ghostline. Try again in a moment.");
  }
  if (res && typeof res === 'object' && typeof res.error === 'string' && res.error) throw new Error(res.error);
  return res;
}

/**
 * The "more verdicts remain" note for a truncated bulk publish. Publishing again continues only in the
 * project it ran for, so when the page shows another project the note names the one to switch to.
 */
export function moreRemainText(backfillProjectKey, projectKey) {
  if (!backfillProjectKey || backfillProjectKey === projectKey) return 'More verdicts remain: publish again.';
  return `More ${backfillProjectKey} verdicts remain: switch to ${backfillProjectKey} to continue.`;
}

/** Who can read what is published: the objects are scoped to the whole workspace (src/graph/publish.js). */
export const WORKSPACE_READERS_NOTE =
  'Published verdicts can be read by everyone in this workspace who can see Teamwork Graph objects. Work items not visible to the whole workspace (issue security or project permissions) are never published.';
export const ADMIN_ONLY_NOTE = "Only a Jira admin can publish a project's existing verdicts.";

function ago(iso) {
  return agoWords(iso) || null;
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
      const more = r?.truncated ? ` ${moreRemainText(projectKey, projectKey)}` : '';
      const failed = r?.failed ? ` ${r.failed} rejected.` : '';
      const retractFailed = r?.retractFailed ? ` ${r.retractFailed} could not be removed from the graph and may still be visible.` : '';
      const restricted = r?.restricted ? ` ${r.restricted} not visible to the whole workspace (issue security or project permissions) kept out of the graph.` : '';
      const resumed = r?.resumedFrom ? ` (continued after the ${r.resumedFrom} newest)` : '';
      toast?.(r?.failed || r?.retractFailed ? 'error' : 'success', `Published ${r?.published ?? 0} of ${r?.total ?? 0} ${projectKey} verdicts to the Teamwork Graph${resumed}.${failed}${retractFailed}${restricted}${more}`);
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

  // Publishing is for Jira admins (src/graph/backfill.js); an older backend without the flag keeps the button.
  const canPublish = status.canPublish !== false;
  const last = ago(status.lastPublishedAt);
  const bf = status.lastBackfill;
  const bfAgo = bf ? ago(bf.at) : null;
  const lastError = status.lastError && Date.parse(status.lastErrorAt || 0) > Date.parse(status.lastPublishedAt || 0) ? status.lastError : null;
  // "More verdicts remain" only when the truncated bulk publish was this project's: another project's is in the details.
  const moreHere = Boolean(bf?.truncated && canPublish && (!bf.projectKey || bf.projectKey === projectKey));
  return (
    <div className="twg twg--on">
      <span className="twg__dot" aria-hidden="true" />
      <span className="twg__line" role="status">
        <strong>Teamwork Graph: connected</strong>
        {last ? ` · last published ${last}` : ''}
        {lastError && <span className="twg__err"> · Last error: {lastError}</span>}
        {moreHere && <span className="twg__more"> · {moreRemainText(bf.projectKey, projectKey)}</span>}
      </span>
      {canPublish && (
        <button type="button" className="btn btn--sm" onClick={publish} disabled={!projectKey || busy} title="Publish every existing Ghostline verdict in this project">
          {busy ? 'Publishing…' : `Publish ${projectKey || ''} verdicts`}
        </button>
      )}
      <details className="twg__about">
        <summary>About publishing</summary>
        <p>
          Every verdict is published as proof-of-fix evidence on its work item
          {status.connectionName ? ` (connection: ${status.connectionName})` : ''}
          {status.lastIssueKey ? `; the last one was ${status.lastIssueKey}` : ''}, so Rovo Search, Chat and agents can find it.
          {bf && (
            <span className="twg__backfill">
              {' '}
              Last bulk publish{bf.projectKey ? ` of ${bf.projectKey}` : ''}
              {bfAgo ? ` (${bfAgo})` : ''}: {bf.published ?? 0} of {bf.total ?? 0} verdicts
              {bf.failed ? `, ${bf.failed} rejected` : ''}
              {bf.retractFailed ? `, ${bf.retractFailed} could not be removed from the graph` : ''}
              {bf.restricted ? `, ${bf.restricted} not visible to the whole workspace (issue security or project permissions) kept private` : ''}.
              {bf.truncated && canPublish && !moreHere && ` ${moreRemainText(bf.projectKey, projectKey)}`}
            </span>
          )}
          <span className="twg__scope"> {WORKSPACE_READERS_NOTE}</span>
          {!canPublish && <span className="twg__scope"> {ADMIN_ONLY_NOTE}</span>}
        </p>
      </details>
    </div>
  );
}

export default TeamworkGraphStatus;
