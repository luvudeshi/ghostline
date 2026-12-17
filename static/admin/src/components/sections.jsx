import React, { useMemo, useState } from 'react';
import { api, openUrl } from '../api.js';
import { Field, LoadingBlock, Pill, Section, Spinner, StatusDot, fmtInt, fmtMonth, fmtMs, fmtUsd, fmtWhen } from './ui.jsx';

const ROLE_LABEL = { live: 'Live verification', audit: 'Retro audit', fallback: 'Fallback' };
const SOURCE_LABEL = { settings: 'set on this page', 'forge-variable': 'Forge variable', default: 'Ghostline default' };

/* Rough token profile of one live verification (localize + compare + claim check + baseline share),
   used only to show a per-verification price hint before real usage exists. */
const TYPICAL_VERIFICATION = { calls: 4, inputTokens: 5200, outputTokens: 900 };
export function estimateVerificationCost(option) {
  if (!option) return null;
  const { calls, inputTokens, outputTokens } = TYPICAL_VERIFICATION;
  return (calls * (inputTokens * option.inputPerMTok + outputTokens * option.outputPerMTok)) / 1e6;
}

/* ============================================================================================= */
/* 1. Status                                                                                      */
/* ============================================================================================= */

export function StatusSection({ data, toast }) {
  const [result, setResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const label = (id) => data.modelOptions.find((o) => o.id === id)?.label || id;

  const test = async () => {
    setTesting(true);
    try {
      const r = await api.testConnection();
      setResult(r);
      toast(r.ok ? 'success' : 'error', r.ok ? 'Claude connection OK' : r.message || 'Connection check failed');
    } catch (e) {
      setResult({ ok: false, keyConfigured: data.apiKeyConfigured, checks: [], message: e.message });
    } finally {
      setTesting(false);
    }
  };

  const keyOk = result ? result.keyConfigured : data.apiKeyConfigured;
  return (
    <Section
      id="status"
      title="Status"
      description="Ghostline sends before/after photos to Claude vision from Forge. Photo forensics (hashes, EXIF, reuse) run even without AI."
      aside={
        <button type="button" className="btn btn--primary" onClick={test} disabled={testing}>
          {testing ? <Spinner label="Testing" /> : null}
          {testing ? 'Testing…' : 'Test connection'}
        </button>
      }
    >
      <div className="status-grid">
        <div className="status-tile">
          <StatusDot ok={keyOk} />
          <div>
            <div className="status-tile__title">Anthropic API key</div>
            <div className="muted small">
              {keyOk ? 'Configured as an encrypted Forge variable.' : (
                <>
                  Not set. Run <code>forge variables set --encrypt ANTHROPIC_API_KEY …</code> and redeploy. Until then every verdict goes to human review.
                </>
              )}
            </div>
          </div>
        </div>
        {['live', 'audit'].map((mode) => {
          const eff = data.effectiveModels?.[mode];
          return (
            <div className="status-tile" key={mode}>
              <StatusDot ok={result ? (result.checks.find((c) => c.model === eff?.model)?.ok ?? null) : null} />
              <div>
                <div className="status-tile__title">{ROLE_LABEL[mode]} model</div>
                <div className="small">
                  <strong>{label(eff?.model)}</strong> <span className="muted">· {SOURCE_LABEL[eff?.source] || eff?.source}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {result && (
        <div className={`conn-result ${result.ok ? 'conn-result--ok' : 'conn-result--bad'}`} role="status">
          <div className="conn-result__head">
            <StatusDot ok={result.ok} />
            <strong>{result.message}</strong>
            <span className="muted small">checked {fmtWhen(result.checkedAt)}</span>
          </div>
          {result.checks?.length > 0 && (
            <table className="mini-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Used for</th>
                  <th className="num">Latency</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {result.checks.map((c) => (
                  <tr key={c.model}>
                    <td>
                      <strong>{c.displayName || label(c.model)}</strong>
                      <div className="muted small mono">{c.model}</div>
                    </td>
                    <td>{(c.roles || []).map((r) => ROLE_LABEL[r]).join(', ') || '–'}</td>
                    <td className="num">{fmtMs(c.latencyMs)}</td>
                    <td>
                      <Pill tone={c.ok ? 'success' : 'danger'}>{c.ok ? 'Reachable' : c.status ? `HTTP ${c.status}` : 'Failed'}</Pill>
                      {!c.ok && <div className="small conn-msg">{c.message}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small conn-note">The check reads model metadata (GET /v1/models), so it costs no tokens.</p>
        </div>
      )}
    </Section>
  );
}

/* ============================================================================================= */
/* 2. Enforcement                                                                                 */
/* ============================================================================================= */

export function EnforcementSection({ draft, setDraft, data, projects, projectsError, errors, aside = null }) {
  const e = draft.enforcement;
  const [q, setQ] = useState('');
  const set = (patch) => setDraft((d) => ({ ...d, enforcement: { ...d.enforcement, ...patch } }));
  const selected = new Set(e.projects);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = projects || [];
    return needle ? list.filter((p) => p.key.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle)) : list;
  }, [projects, q]);
  const toggle = (key) => set({ projects: selected.has(key) ? e.projects.filter((k) => k !== key) : [...e.projects, key] });
  const unknown = e.projects.filter((k) => projects && !projects.some((p) => p.key === k));

  return (
    <Section
      id="enforcement"
      title="Enforcement"
      description="Where the “Ghostline proof-of-fix” workflow validator blocks a transition until the repair photo is verified."
      aside={aside}
    >
      <Field label="Projects that require proof-of-fix" error={errors.projects}>
        <div className="seg" role="radiogroup" aria-label="Enforced projects">
          <button type="button" role="radio" aria-checked={e.allProjects} className={`seg__btn ${e.allProjects ? 'is-on' : ''}`} onClick={() => set({ allProjects: true })}>
            All projects
          </button>
          <button type="button" role="radio" aria-checked={!e.allProjects} className={`seg__btn ${!e.allProjects ? 'is-on' : ''}`} onClick={() => set({ allProjects: false })}>
            Selected projects{!e.allProjects && e.projects.length ? ` (${e.projects.length})` : ''}
          </button>
        </div>
      </Field>
      {e.allProjects ? (
        <p className="muted small">Every workflow that includes the Ghostline validator enforces it. Projects without the validator are never affected.</p>
      ) : (
        <div className="picker">
          <div className="picker__bar">
            <input className="search" type="search" placeholder="Filter projects" value={q} onChange={(ev) => setQ(ev.target.value)} aria-label="Filter projects" />
            <span className="muted small">
              {e.projects.length} selected · in other projects the validator lets transitions through
            </span>
          </div>
          {projects === null ? (
            <LoadingBlock label="Loading projects…" />
          ) : projectsError ? (
            <p className="field__error">Could not load projects: {projectsError.message}</p>
          ) : (
            <ul className="picker__list" role="group" aria-label="Projects">
              {filtered.map((p) => (
                <li key={p.key}>
                  <label className={`picker__item ${selected.has(p.key) ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={selected.has(p.key)} onChange={() => toggle(p.key)} />
                    <span className="tag">{p.key}</span>
                    <span className="picker__name">{p.name}</span>
                  </label>
                </li>
              ))}
              {unknown.map((k) => (
                <li key={k}>
                  <label className="picker__item is-on">
                    <input type="checkbox" checked onChange={() => toggle(k)} />
                    <span className="tag">{k}</span>
                    <span className="picker__name muted">Not visible to you</span>
                  </label>
                </li>
              ))}
              {!filtered.length && !unknown.length && <li className="muted small picker__empty">No projects match “{q}”.</li>}
            </ul>
          )}
          <p className="muted small picker__note">
            Projects that are not enforced are still verified (and use Claude) whenever an AFTER photo is captured: technicians still see the verdict, but the
            transition is never blocked. Enforcement scope does not reduce Claude spend.
          </p>
        </div>
      )}

      <Field label="When the AI is uncertain" error={errors.uncertainPolicy}>
        <div className="choice-cards" role="radiogroup" aria-label="Uncertain verdict policy">
          {[
            {
              id: 'block',
              title: 'Block until a reviewer decides',
              body: 'The transition is blocked and the work item appears in Ghostline Audit → Review queue. Safest choice for regulated work.',
              tag: 'Recommended',
            },
            {
              id: 'allow',
              title: 'Allow, flagged for review',
              body: 'The technician can close the work item; it keeps the “Needs review” status and stays in the review queue (JQL: ghostlineStatus = uncertain).',
            },
          ].map((c) => (
            <label key={c.id} className={`choice-card ${e.uncertainPolicy === c.id ? 'is-on' : ''}`}>
              <input type="radio" name="uncertainPolicy" value={c.id} checked={e.uncertainPolicy === c.id} onChange={() => set({ uncertainPolicy: c.id })} />
              <span className="choice-card__title">
                {c.title} {c.tag && <Pill tone="disc">{c.tag}</Pill>}
              </span>
              <span className="choice-card__body">{c.body}</span>
            </label>
          ))}
        </div>
      </Field>

      <Field
        label="Exemption label"
        htmlFor="exemptLabel"
        error={errors.exemptLabel}
        hint={
          <>
            Work items with this label skip the check (emergencies, work that can’t be photographed). Find them with{' '}
            <code>labels = {e.exemptLabel || '…'}</code>.{' '}
            {e.exemptLabel !== data.defaults.enforcement.exemptLabel && (
              <>
                The built-in <code>{data.defaults.enforcement.exemptLabel}</code> label keeps working too.
              </>
            )}
          </>
        }
      >
        <input id="exemptLabel" className="input input--md" value={e.exemptLabel} onChange={(ev) => set({ exemptLabel: ev.target.value.replace(/\s+/g, '-') })} maxLength={255} spellCheck={false} />
      </Field>
    </Section>
  );
}

/* ============================================================================================= */
/* 3. Thresholds                                                                                  */
/* ============================================================================================= */

function NumberField({ id, label, hint, value, onChange, limits, unit, error }) {
  const [min, max] = limits || [0, 100];
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <div className="num-input">
        <input id={id} className="input input--num" type="number" inputMode="numeric" min={min} max={max} step={1} value={value} onChange={(e) => onChange(e.target.value)} />
        {unit && <span className="muted small">{unit}</span>}
        <span className="muted small num-input__range">
          {min}–{max}
        </span>
      </div>
    </Field>
  );
}

/** The calibration table loads at most this many projects at once (resolver MAX_CALIBRATION_PROJECTS). */
export const CALIBRATION_PAGE = 30;

export function ThresholdsSection({ draft, setDraft, data, projects, savedPassMin, errors, toast, aside = null }) {
  const t = draft.thresholds;
  const limits = data.limits;
  const set = (k, v) => setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, [k]: v } }));
  const [advanced, setAdvanced] = useState(false);
  const [cals, setCals] = useState(null);
  const [calError, setCalError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [confirmKey, setConfirmKey] = useState(null);
  const [calQ, setCalQ] = useState('');

  // Every enforced project, narrowed by the search box; the table shows CALIBRATION_PAGE at a time.
  const allCandidateKeys = useMemo(
    () => (draft.enforcement.allProjects ? (projects || []).map((p) => p.key) : draft.enforcement.projects),
    [draft.enforcement.allProjects, draft.enforcement.projects, projects],
  );
  const matchingKeys = useMemo(() => {
    const needle = calQ.trim().toLowerCase();
    if (!needle) return allCandidateKeys;
    return allCandidateKeys.filter((k) => {
      const nm = projects?.find((p) => p.key === k)?.name || '';
      return k.toLowerCase().includes(needle) || nm.toLowerCase().includes(needle);
    });
  }, [allCandidateKeys, calQ, projects]);
  const candidateKeys = useMemo(() => matchingKeys.slice(0, CALIBRATION_PAGE), [matchingKeys]);
  const truncated = matchingKeys.length > candidateKeys.length;

  const load = async () => {
    setCalError(null);
    try {
      const r = await api.getCalibrations(candidateKeys);
      setCals(r.calibrations || []);
    } catch (e) {
      setCalError(e);
      setCals([]);
    }
  };

  const reset = async (key) => {
    setBusyKey(key);
    setConfirmKey(null);
    try {
      const r = await api.resetCalibration(key);
      setCals((list) => (list || []).map((c) => (c.projectKey === key ? { projectKey: key, ...(r.calibration || {}), resetAt: r.resetAt } : c)));
      toast('success', `Calibration for ${key} reset`);
    } catch (e) {
      toast('error', e.message);
    } finally {
      setBusyKey(null);
    }
  };

  const passMin = Number(t.passMinConfidence);
  const name = (key) => projects?.find((p) => p.key === key)?.name || key;

  return (
    <Section
      id="thresholds"
      title="Thresholds"
      description="How sure Claude must be before Ghostline passes a fix on its own. Anything less confident goes to a human."
      aside={aside}
    >
      <Field label="Minimum confidence to PASS" htmlFor="passMin" error={errors.passMinConfidence}>
        <div className="slider-row">
          <input
            id="passMin"
            type="range"
            min={limits.passMinConfidence[0]}
            max={limits.passMinConfidence[1]}
            value={Number.isFinite(passMin) ? passMin : 70}
            onChange={(e) => set('passMinConfidence', e.target.value)}
            aria-describedby="passMin-scale"
          />
          <input className="input input--num" type="number" min={limits.passMinConfidence[0]} max={limits.passMinConfidence[1]} value={t.passMinConfidence} onChange={(e) => set('passMinConfidence', e.target.value)} aria-label="Minimum confidence percent" />
          <span className="muted">%</span>
        </div>
        <div id="passMin-scale" className="slider-scale small muted">
          <span>More automatic passes</span>
          <span>More human review</span>
        </div>
        <p className="field__hint">
          Default {data.defaults.thresholds.passMinConfidence}%. Projects with 3+ reviewer decisions are calibrated automatically: when reviewers often
          overrule the model, its bar rises (and vice versa), relative to this value.
        </p>
      </Field>

      <div className="subhead">
        <h3>Calibrated thresholds by project</h3>
        <span className="subhead__tools">
          {allCandidateKeys.length > CALIBRATION_PAGE && (
            <input
              className="search search--sm"
              type="search"
              placeholder="Find a project"
              value={calQ}
              onChange={(ev) => setCalQ(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter') load();
              }}
              aria-label="Find a project to show its calibration"
            />
          )}
          <button type="button" className="btn btn--sm" onClick={load} disabled={!candidateKeys.length}>
            {cals ? 'Refresh' : 'Load calibration'}
          </button>
        </span>
      </div>
      {truncated && (
        <p className="muted small">
          Showing {candidateKeys.length} of {matchingKeys.length} {calQ.trim() ? 'matching' : 'enforced'} projects. Search by key or name to see the others.
        </p>
      )}
      {calQ.trim() && !matchingKeys.length && <p className="muted small">No enforced project matches “{calQ}”.</p>}
      {passMin !== Number(savedPassMin) && cals && <p className="muted small">Values below use the saved minimum ({savedPassMin}%). Save to recalculate.</p>}
      {calError && <p className="field__error">{calError.message}</p>}
      {!cals ? (
        <p className="muted small">
          {candidateKeys.length
            ? `Shows the effective PASS threshold for ${candidateKeys.length} enforced project${candidateKeys.length === 1 ? '' : 's'} (read from reviewer decisions).`
            : 'Select at least one project to see calibration.'}
        </p>
      ) : cals.length === 0 ? (
        <p className="muted small">No projects to show.</p>
      ) : (
        <table className="mini-table">
          <thead>
            <tr>
              <th>Project</th>
              <th className="num">PASS threshold</th>
              <th className="num">Reviewer agreement</th>
              <th className="num">Decisions</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {cals.map((c) => (
              <tr key={c.projectKey}>
                <td>
                  <span className="tag">{c.projectKey}</span> {name(c.projectKey)}
                  {c.resetAt && <div className="muted small">reset {fmtWhen(c.resetAt)}</div>}
                </td>
                <td className="num">
                  {c.error ? (
                    <span className="muted small">{c.error}</span>
                  ) : (
                    <>
                      <strong>{c.threshold}%</strong>{' '}
                      {c.calibrated ? (
                        <Pill tone={c.threshold > Number(savedPassMin) ? 'warning' : 'success'} title="Adjusted from reviewer decisions">
                          {c.threshold > Number(savedPassMin) ? `+${c.threshold - Number(savedPassMin)}` : c.threshold < Number(savedPassMin) ? `${c.threshold - Number(savedPassMin)}` : '±0'}
                        </Pill>
                      ) : (
                        <Pill tone="neutral" title="Fewer than 3 reviewer decisions">default</Pill>
                      )}
                    </>
                  )}
                </td>
                <td className="num">{c.agreementRate == null ? '–' : `${Math.round(c.agreementRate * 100)}%`}</td>
                <td className="num">{fmtInt(c.total)}</td>
                <td className="num">
                  {confirmKey === c.projectKey ? (
                    <span className="confirm-inline">
                      <span className="small">Ignore past decisions?</span>
                      <button type="button" className="btn btn--sm btn--danger" onClick={() => reset(c.projectKey)}>
                        Reset
                      </button>
                      <button type="button" className="btn btn--sm btn--subtle" onClick={() => setConfirmKey(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="btn btn--sm btn--subtle" disabled={busyKey === c.projectKey || (!c.total && !c.resetAt)} onClick={() => setConfirmKey(c.projectKey)}>
                      {busyKey === c.projectKey ? <Spinner label="Resetting" /> : 'Reset'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">Reset keeps the reviewer history for audits; calibration simply starts counting again from now.</p>

      <button type="button" className="disclosure" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
        <span className={`disclosure__chev ${advanced ? 'is-open' : ''}`} aria-hidden="true">
          ›
        </span>
        Advanced forensics
      </button>
      {advanced && (
        <div className="advanced-grid">
          <NumberField
            id="dhashIdentical"
            label="Identical photo (hash distance)"
            hint="AFTER this close to BEFORE fails as the same photo. Lower = stricter matching."
            value={t.dhashIdentical}
            onChange={(v) => set('dhashIdentical', v)}
            limits={limits.dhashIdentical}
            unit="/ 64 bits"
            error={errors.dhashIdentical}
          />
          <NumberField
            id="dhashReused"
            label="Reused photo (hash distance)"
            hint="AFTER this close to any other work item’s photo fails as reused."
            value={t.dhashReused}
            onChange={(v) => set('dhashReused', v)}
            limits={limits.dhashReused}
            unit="/ 64 bits"
            error={errors.dhashReused}
          />
          <NumberField
            id="dhashRecurrence"
            label="Recurrence candidate (hash distance)"
            hint="Earlier Done work items this similar are checked by Claude for “same asset, problem came back”."
            value={t.dhashRecurrence}
            onChange={(v) => set('dhashRecurrence', v)}
            limits={limits.dhashRecurrence}
            unit="/ 64 bits"
            error={errors.dhashRecurrence}
          />
          <NumberField
            id="gpsMaxMeters"
            label="GPS mismatch distance"
            hint="BEFORE and AFTER taken further apart than this get a soft warning."
            value={t.gpsMaxMeters}
            onChange={(v) => set('gpsMaxMeters', v)}
            limits={limits.gpsMaxMeters}
            unit="metres"
            error={errors.gpsMaxMeters}
          />
        </div>
      )}
    </Section>
  );
}

/* ============================================================================================= */
/* 4. Models                                                                                      */
/* ============================================================================================= */

export function ModelsSection({ draft, setDraft, data, aside = null }) {
  const set = (mode, id) => setDraft((d) => ({ ...d, models: { ...d.models, [mode]: id } }));
  const env = data.envModels || {};
  const contract = data.contractModels || {};
  const optionLabel = (id) => data.modelOptions.find((o) => o.id === id)?.label || id;
  return (
    <Section
      id="models"
      title="Models"
      description="Which Claude model verifies fixes. Live verification runs when a technician captures an AFTER photo; retro audits re-check closed work in bulk."
      aside={aside}
    >
      {['live', 'audit'].map((mode) => {
        const chosen = draft.models[mode] ?? null;
        const variable = mode === 'audit' ? 'GHOSTLINE_MODEL_AUDIT' : 'GHOSTLINE_MODEL_LIVE';
        const autoModel = env[mode] || contract[mode] || null;
        const autoOption = data.modelOptions.find((o) => o.id === autoModel);
        const autoEst = autoOption ? estimateVerificationCost(autoOption) : null;
        return (
        <Field key={mode} label={ROLE_LABEL[mode]}>
          <div className="model-cards" role="radiogroup" aria-label={`${ROLE_LABEL[mode]} model`}>
            <label className={`model-card model-card--auto ${chosen === null ? 'is-on' : ''}`}>
              <input type="radio" name={`model-${mode}`} value="" checked={chosen === null} onChange={() => set(mode, null)} />
              <span className="model-card__name">{env[mode] ? 'Use Forge variable' : 'Ghostline default'}</span>
              <span className="model-card__tier">{autoModel ? optionLabel(autoModel) : 'Default model'}</span>
              <span className="model-card__price small muted">{env[mode] ? 'Set with forge variables' : 'Follows Ghostline updates'}</span>
              {autoEst != null && <span className="model-card__est small">≈ {fmtUsd(autoEst, autoEst < 0.01 ? 4 : 3)} per {mode === 'audit' ? 'item' : 'verification'}</span>}
            </label>
            {data.modelOptions.map((o) => {
              const est = estimateVerificationCost(o);
              const on = chosen === o.id;
              return (
                <label key={o.id} className={`model-card ${on ? 'is-on' : ''}`}>
                  <input type="radio" name={`model-${mode}`} value={o.id} checked={on} onChange={() => set(mode, o.id)} />
                  <span className="model-card__name">{o.label}</span>
                  <span className="model-card__tier">{o.tier}</span>
                  <span className="model-card__price small muted">
                    ${o.inputPerMTok} / ${o.outputPerMTok} per M tokens
                  </span>
                  <span className="model-card__est small">≈ {fmtUsd(est, est < 0.01 ? 4 : 3)} per {mode === 'audit' ? 'item' : 'verification'}</span>
                </label>
              );
            })}
          </div>
          {env[mode] && (
            <p className="field__hint">
              Forge variable <code>{variable}</code> = <code>{env[mode]}</code>
              {chosen === null ? ' is in use.' : '. The model picked here overrides it; choose “Use Forge variable” to follow it again.'}
            </p>
          )}
          {data.effectiveModels?.[mode] && (
            <p className="field__hint">
              Currently in use: <strong>{optionLabel(data.effectiveModels[mode].model)}</strong> ({SOURCE_LABEL[data.effectiveModels[mode].source] || data.effectiveModels[mode].source})
              {chosen !== (data.effectiveModels[mode].source === 'settings' ? data.effectiveModels[mode].model : null) ? ' · changes after you save' : ''}.
            </p>
          )}
        </Field>
        );
      })}
      <p className="muted small">
        If the chosen model is unavailable, Ghostline retries on {data.modelOptions.find((o) => o.id === data.effectiveModels?.fallback)?.label || 'the fallback model'}. Per-verification prices are
        estimates for a typical photo pair; the Usage section shows real spend.
      </p>
    </Section>
  );
}

/* ============================================================================================= */
/* 5. Usage                                                                                       */
/* ============================================================================================= */

function Delta({ now, before, invert = false, fmt = (x) => x }) {
  if (before == null || now == null || !Number.isFinite(Number(before)) || Number(before) === 0) return null;
  const pct = Math.round(((Number(now) - Number(before)) / Number(before)) * 100);
  if (!pct) return <span className="delta">same as last month</span>;
  const good = invert ? pct < 0 : pct > 0;
  return (
    <span className={`delta ${good ? 'delta--good' : 'delta--bad'}`} title={`Last month: ${fmt(before)}`}>
      {pct > 0 ? '▲' : '▼'} {Math.abs(pct)}% vs last month
    </span>
  );
}

export function UsageSection({ usage, usageError, onReload, modelOptions }) {
  const cur = usage?.current;
  const prev = usage?.previous;
  const label = (id) => modelOptions.find((o) => o.id === id)?.label || id;
  return (
    <Section
      id="usage"
      title="Usage"
      description={cur ? `${fmtMonth(cur.month)} so far.` : 'Verifications and Claude spend this month.'}
      aside={
        <button type="button" className="btn btn--sm btn--subtle" onClick={onReload}>
          Refresh
        </button>
      }
    >
      {usageError ? (
        <p className="field__error">{usageError.message}</p>
      ) : !usage ? (
        <LoadingBlock label="Loading usage…" />
      ) : (
        <>
          <div className="stat-row">
            <div className="stat">
              <div className="stat__label">Live verifications</div>
              <div className="stat__value">{fmtInt(cur.verifications)}</div>
              <Delta now={cur.verifications} before={prev?.verifications} />
            </div>
            <div className="stat">
              <div className="stat__label">Avg. time to verdict</div>
              <div className="stat__value">{fmtMs(cur.avgLatencyMs)}</div>
              <Delta now={cur.avgLatencyMs} before={prev?.avgLatencyMs} invert fmt={fmtMs} />
            </div>
            <div className="stat">
              <div className="stat__label">Retro-audit items</div>
              <div className="stat__value">{fmtInt(cur.auditItems || 0)}</div>
              <span className="muted small">counted apart from live verifications</span>
            </div>
            <div className="stat">
              <div className="stat__label">Estimated Claude cost</div>
              <div className="stat__value">{fmtUsd(cur.estimatedCostUsd)}</div>
              <span className="muted small">{cur.costPerVerificationUsd != null ? `${fmtUsd(cur.costPerVerificationUsd, 3)} per verdict (live + audit)` : 'list prices'}</span>
            </div>
            <div className="stat">
              <div className="stat__label">Model calls</div>
              <div className="stat__value">{fmtInt(cur.calls)}</div>
              <span className="muted small">
                {fmtInt(cur.inputTokens)} in · {fmtInt(cur.outputTokens)} out tokens
              </span>
            </div>
          </div>
          {cur.byModel?.length > 0 ? (
            <table className="mini-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th className="num">Calls</th>
                  <th className="num">Input tokens</th>
                  <th className="num">Output tokens</th>
                  <th className="num">Est. cost</th>
                </tr>
              </thead>
              <tbody>
                {cur.byModel.map((m) => (
                  <tr key={m.model}>
                    <td>{label(m.model)}</td>
                    <td className="num">{fmtInt(m.calls)}</td>
                    <td className="num">{fmtInt(m.inputTokens)}</td>
                    <td className="num">{fmtInt(m.outputTokens)}</td>
                    <td className="num">{fmtUsd(m.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">No Claude calls recorded this month yet. Counters start with the first verification.</p>
          )}
          {cur.partial && <p className="muted small">Very busy month: totals include the first {fmtInt(4000)} recorded jobs only.</p>}
          <p className="muted small">Costs are estimated from token counts at Anthropic list prices; your Anthropic invoice is authoritative.</p>
        </>
      )}
    </Section>
  );
}

/* ============================================================================================= */
/* 6. Setup checklist                                                                             */
/* ============================================================================================= */

export function SetupSection({ setup, setupError, onReload }) {
  const items = setup?.items || {};
  const v = items.validator || {};
  const rows = [
    {
      id: 'apiKey',
      ok: items.apiKey?.ok ?? null,
      title: 'Claude API key configured',
      body: items.apiKey?.ok ? (
        'Ghostline can call Claude vision.'
      ) : (
        <>
          From the app directory run <code>forge variables set --encrypt ANTHROPIC_API_KEY &lt;key&gt;</code>, then <code>forge deploy</code>.
        </>
      ),
    },
    {
      id: 'validator',
      ok: v.ok === true ? true : v.draftOnly ? 'warn' : v.ok,
      title: 'Proof-of-fix validator added to a workflow',
      body:
        v.ok === true ? (
          <>
            Active in{' '}
            {v.workflows
              .filter((w) => !w.draft)
              .map((w) => `${w.name}${w.transitions?.length ? ` (${w.transitions.join(', ')})` : ''}`)
              .join('; ')}
            .
          </>
        ) : (
          <>
            {v.error ? `${v.error} ` : v.draftOnly ? 'Found only in a draft workflow: publish it. ' : ''}
            In the workflow editor select the transition to Done → <strong>Rules</strong> → <strong>Add rule</strong> → <strong>Validate details</strong> →{' '}
            <strong>Ghostline proof-of-fix</strong>, then <strong>Publish</strong>.
          </>
        ),
      action: { label: 'Open workflows', url: '/secure/admin/workflows/ListWorkflows.jspa' },
    },
    {
      id: 'mcp',
      ok: null,
      title: 'Rovo agent & MCP tools enabled',
      body: (
        <>
          A site admin must switch the tools on: <strong>Atlassian Administration</strong> → <strong>Apps</strong> → <strong>Sites</strong> → your site →{' '}
          <strong>Connected apps</strong> → <strong>Ghostline</strong> → <strong>Tools</strong>. Apps cannot read this setting, so check it there.
        </>
      ),
      action: { label: 'Open Administration', url: 'https://admin.atlassian.com' },
    },
    {
      id: 'sampleData',
      ok: items.sampleData?.ok ?? null,
      title: 'Work items with photos to verify',
      body: items.sampleData?.ok ? (
        items.sampleData.seeded ? 'Sample data is loaded (label ghostline-sample or ghostline-seed).' : 'Ghostline has already verified work items on this site.'
      ) : items.sampleData?.error ? (
        items.sampleData.error
      ) : (
        <>
          Attach a BEFORE photo to a work item and capture the AFTER photo in the Ghostline panel, or open <strong>Ghostline Audit</strong> →{' '}
          <strong>Load sample data</strong> to install a ready-made demo project.
        </>
      ),
    },
  ];
  const done = rows.filter((r) => r.ok === true).length;

  return (
    <Section
      id="setup"
      title="Setup checklist"
      description={setup ? `${done} of ${rows.length} confirmed${setup.checkedAt ? ` · checked ${fmtWhen(setup.checkedAt)}` : ''}` : 'Everything Ghostline needs to run end to end.'}
      aside={
        <button type="button" className="btn btn--sm btn--subtle" onClick={onReload}>
          Re-check
        </button>
      }
    >
      {setupError && <p className="field__error">{setupError.message}</p>}
      {!setup && !setupError ? (
        <LoadingBlock label="Checking setup…" />
      ) : (
        <ol className="checklist">
          {rows.map((r) => (
            <li key={r.id} className={`checklist__item ${r.ok === true ? 'is-done' : ''}`}>
              <StatusDot ok={r.ok} label={r.ok === true ? 'done' : r.ok === false ? 'to do' : 'check manually'} />
              <div className="checklist__body">
                <div className="checklist__title">
                  {r.title} {r.ok === null && <Pill tone="neutral">manual check</Pill>}
                </div>
                <div className="small checklist__text">{r.body}</div>
              </div>
              {r.action && r.ok !== true && (
                <button type="button" className="btn btn--sm" onClick={(e) => openUrl(r.action.url, e)}>
                  {r.action.label}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
