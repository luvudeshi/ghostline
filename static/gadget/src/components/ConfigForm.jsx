import React, { useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import { api, WINDOW_OPTIONS, DEFAULT_DAYS } from '../api.js';
import { GhostMark } from './GhostMark.jsx';
import { DraftPair } from './DraftPair.jsx';
import { ProjectKeyField } from './ProjectKeyField.jsx';

// The sample data's project key: DEFAULT_SAMPLE_PROJECT in src/resolvers/sampleData.js.
const SAMPLE_KEY = 'GHST';

/** Edit entry point: project + window, persisted with view.submit() as the gadget configuration. */
export function ConfigForm({ initial }) {
  const [projects, setProjects] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [cut, setCut] = useState(false); // the list stopped at 500 projects
  const [projectKey, setProjectKey] = useState(initial?.projectKey || '');
  const [days, setDays] = useState(WINDOW_OPTIONS.includes(Number(initial?.days)) ? Number(initial.days) : DEFAULT_DAYS);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    api
      .projectOptions(initial?.projectKey)
      .then(({ projects: list, truncated }) => {
        setCut(truncated);
        const valid = (list ?? []).filter((p) => p?.key);
        setProjects(valid);
        // The sample project first (judges load it from Get started), then the team's dev project, then the first.
        setProjectKey((cur) => cur || valid.find((p) => p.key === SAMPLE_KEY)?.key || valid.find((p) => p.key === 'FAC')?.key || valid[0]?.key || '');
      })
      .catch((e) => setLoadError(e?.message || "Couldn't load your projects. Close this and select Configure again."));
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!projectKey) return;
    setSaving(true);
    setSaveError(null);
    try {
      await view.submit({ projectKey, days });
    } catch (err) {
      setSaveError(err?.message || "Couldn't save these settings. Select Save to try again.");
      setSaving(false);
    }
  };

  return (
    <div className="config-layout">
      <form className="config" onSubmit={submit}>
        <div className="config__head">
          <GhostMark />
          <div>
            <h2>Real fix rate</h2>
            <p>Compares the work items Jira marks Done with the ones Ghostline verified from photos.</p>
          </div>
        </div>

        <label className="field">
          <span className="field__label">Project</span>
          {loadError ? (
            <span className="field__error" role="alert">
              {loadError}
            </span>
          ) : (
            <select
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              disabled={!projects}
              required
            >
              {!projects && <option value="">Loading projects…</option>}
              {projects?.length === 0 && <option value="">No projects you can browse</option>}
              {projects?.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name} ({p.key})
                </option>
              ))}
            </select>
          )}
        </label>

        {cut && (
          <ProjectKeyField
            onFound={(p) => {
              setProjects((list) => (list.some((x) => x.key === p.key) ? list : [...list, p]));
              setProjectKey(p.key);
            }}
          />
        )}

        <fieldset className="field">
          <legend className="field__label">Period</legend>
          <div className="seg-ctl">
            {WINDOW_OPTIONS.map((d) => (
              <label key={d} className={`seg-ctl__opt ${days === d ? 'is-on' : ''}`}>
                <input type="radio" name="days" value={d} checked={days === d} onChange={() => setDays(d)} />
                {d} days
              </label>
            ))}
          </div>
        </fieldset>

        {saveError && <p className="field__error" role="alert">{saveError}</p>}
        <div className="config__actions">
          <button type="submit" className="btn btn--primary" disabled={!projectKey || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="btn" onClick={() => view.close().catch(() => {})} disabled={saving}>
            Cancel
          </button>
        </div>
      </form>
      <aside className="config__preview" aria-label="Preview">
        <p className="config__scope">
          {projectKey || 'Your project'}, last {days} days
        </p>
        <DraftPair dimension />
        <p className="config__note">Ghostline fills this in from the project's audit.</p>
      </aside>
    </div>
  );
}
