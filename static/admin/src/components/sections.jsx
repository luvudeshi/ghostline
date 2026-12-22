import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, openUrl } from '../api.js';
import { Field, LoadingBlock, Section, Spinner, StatusDot, fmtInt, fmtMonth, fmtMs, fmtUsd, fmtWhen, listKeys, withCode } from './ui.jsx';
import { ExternalIcon, Glyph, LockIcon, OpenLockIcon } from './Icons.jsx';
import { MiniRuler, ThresholdControl } from './Ruler.jsx';
import { projectGate, signoffLine } from '../lib/gateCopy.js';
import { budgetLine } from '../lib/budget.js';

export const ROLE_LABEL = { live: 'Live verification', audit: 'Audit', fallback: 'Fallback' };
const SOURCE_LABEL = { settings: 'set on this page', 'forge-variable': 'from a Forge variable', default: 'Ghostline default' };

/* Rough token profile of one live verification (localize + compare + claim check + baseline share),
   used only to show a per-verification price hint before real usage exists. */
const TYPICAL_VERIFICATION = { calls: 4, inputTokens: 5200, outputTokens: 900 };
export function estimateVerificationCost(option) {
  if (!option) return null;
  const { calls, inputTokens, outputTokens } = TYPICAL_VERIFICATION;
  return (calls * (inputTokens * option.inputPerMTok + outputTokens * option.outputPerMTok)) / 1e6;
}
const fmtEst = (est) => (est == null ? '' : `about ${fmtUsd(est, est < 0.01 ? 4 : 3)}`);

/* ============================================================================================= */
/* Setup checklist, with the connection test on the API key row                                  */
/* ============================================================================================= */

const STATE_WORD = { pass: 'Done', todo: 'To do', review: 'Draft only', idle: 'Check by hand', pending: 'Checking' };

/* An unmet step is work still to do, not an error: it reads neutral (hollow circle, plain chip). Red stays for
   real failures, such as the setup status not loading. */
function rowTone(ok) {
  return ok === true ? 'pass' : ok === false ? 'todo' : ok === 'warn' ? 'review' : 'idle';
}

/** Results of "Test connection": one ruled row per model, inked in one by one as they arrive. */
function ConnectionResult({ result, label }) {
  if (!result) return null;
  const at = fmtWhen(result.checkedAt);
  return (
    <div className={`conn ${result.ok ? 'conn--pass' : 'conn--fail'}`} role="status" key={result.checkedAt || 'r'}>
      <p className="conn__head">
        <Glyph tone={result.ok ? 'pass' : 'fail'} className="ink-in" />
        <span>
          <strong>{result.ok ? 'Connected to Claude.' : 'Claude is not reachable.'}</strong>{' '}
          {result.ok ? null : result.keyConfigured === false ? 'No API key is set yet. Follow the two steps above, then test again.' : result.message ? withCode(result.message) : null}
          {at ? ` Checked ${at}.` : ''}
        </span>
      </p>
      {result.checks?.length > 0 && (
        <ul className="conn__rows">
          {result.checks.map((c, i) => (
            <li key={c.model} className="conn__row" style={{ '--i': i + 1 }}>
              <Glyph tone={c.ok ? 'pass' : 'fail'} className="ink-in" />
              <span className="conn__model">
                <strong>{c.displayName || label(c.model)}</strong>
                <span className="conn__roles">{(c.roles || []).map((r) => ROLE_LABEL[r]).join(', ') || 'Not in use'}</span>
              </span>
              <span className="conn__latency" data-gl-numeric>
                {fmtMs(c.latencyMs)}
              </span>
              <span className={`conn__state ${c.ok ? '' : 'is-fail'}`}>{c.ok ? 'Reachable' : c.status ? `Failed with HTTP ${c.status}` : 'Failed'}</span>
              {!c.ok && c.message && <span className="conn__msg">{withCode(c.message)}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="conn__note">The test only reads model details, so it uses no tokens.</p>
    </div>
  );
}

/**
 * The checklist row marked "Next step" (it gets the ink rule and says so). Until sample data is loaded
 * that is the sample data row: loading it also puts the Done gate rule on the GHST sample project's
 * workflow, so editing a workflow by hand isn't the first thing to do. Otherwise it's the first open row.
 * When the sample data check itself failed (error), the first open row keeps the mark.
 */
export function nextSetupStep(setup, rows) {
  if (!setup) return null;
  const sample = setup.items?.sampleData;
  if (sample && sample.ok !== true && !sample.error && rows.some((r) => r.id === 'sampleData')) return 'sampleData';
  return rows.find((r) => r.ok === false || r.ok === 'warn')?.id ?? null;
}

export function SetupSection({ setup, setupError, checking, onReload, data, conn, onTest }) {
  const items = setup?.items || {};
  const v = items.validator || {};
  const keyOk = conn.result ? conn.result.keyConfigured : (items.apiKey?.ok ?? data.apiKeyConfigured);
  const label = (id) => data.modelOptions.find((o) => o.id === id)?.label || id;
  const activeWorkflows = (v.workflows || []).filter((w) => !w.draft);
  const sampleOk = items.sampleData?.ok;

  const rows = [
    {
      id: 'apiKey',
      ok: typeof keyOk === 'boolean' ? keyOk : null, // known from getSettings even when the setup check fails
      title: 'Claude API key',
      body: keyOk ? (
        <p>Stored as an encrypted Forge variable. Photo checks run even without it.</p>
      ) : (
        <>
          <p>Not set yet. Until it is, every fix waits for a reviewer.</p>
          <p>
            The Claude API key is set by the app’s publisher, not on your site. Ask them to add it, or contact Ghostline support at{' '}
            <a href="https://github.com/luvudeshi/ghostline/issues" target="_blank" rel="noreferrer">
              github.com/luvudeshi/ghostline/issues
            </a>
            , then test the connection here.
          </p>
        </>
      ),
      extra: <ConnectionResult result={conn.result} label={label} />,
      action: (
        <button type="button" className="btn" onClick={onTest} disabled={conn.testing} aria-describedby="setup-apiKey-title">
          {conn.testing && <Spinner label="Testing connection" />}
          {conn.testing ? 'Testing connection' : 'Test connection'}
        </button>
      ),
    },
    {
      id: 'validator',
      ok: v.ok === true ? true : v.draftOnly ? 'warn' : v.ok,
      title: 'Done gate rule on a workflow',
      body:
        v.ok === true ? (
          <p>
            Active in{' '}
            {activeWorkflows.map((w, i) => (
              <React.Fragment key={w.name}>
                {i > 0 && (i === activeWorkflows.length - 1 ? ' and ' : ', ')}
                <strong>{w.name}</strong>
                {w.transitions?.length ? `, on ${w.transitions.join(', ')}` : ''}
              </React.Fragment>
            ))}
            .
          </p>
        ) : (
          <>
            {sampleOk !== true && <p>Load sample data adds this rule to the GHST sample project for you. To gate your own project:</p>}
            <p>
              {v.error ? `${v.error} ` : v.draftOnly ? 'Found only in a draft workflow. Publish it to switch the gate on. ' : ''}
              Add the rule to the transition that moves work items to Done:
            </p>
            <ol className="steps">
              <li>Open the project’s workflow and select the transition to Done.</li>
              <li>
                Under <strong>Rules</strong>, in <strong>Validate details</strong>, select <strong>Add validate details rule</strong>.
              </li>
              <li>
                Choose <strong>Ghostline proof-of-fix</strong>, select <strong>Select</strong>, then select <strong>Add</strong>.
              </li>
              <li>
                Select <strong>Update workflow</strong> so the change is published.
              </li>
            </ol>
            <p>In a team-managed project, the space’s admin adds it from the workflow diagram instead:</p>
            <ol className="steps">
              <li>
                Open <strong>Space settings</strong>, then <strong>Work types</strong>, pick the work type and select <strong>Edit workflow</strong>.
              </li>
              <li>In the diagram, select the transition into Done.</li>
              <li>
                Under <strong>Rules</strong>, in <strong>Validate details</strong>, select <strong>+</strong>, choose <strong>Ghostline proof-of-fix</strong>, then select <strong>Add</strong>.
              </li>
              <li>
                Select <strong>Update workflow</strong>, then <strong>Save</strong>.
              </li>
            </ol>
          </>
        ),
      action: v.ok !== true && { label: 'Open workflows', url: '/secure/admin/workflows/ListWorkflows.jspa' },
    },
    {
      id: 'mcp',
      ok: null,
      title: 'Rovo agent and MCP tools',
      body: (
        <>
          <p>Apps can’t read this setting, so confirm it yourself:</p>
          <ol className="steps">
            <li>
              In <strong>Atlassian Administration</strong>, open <strong>Apps</strong>, then <strong>Sites</strong>, then your site.
            </li>
            <li>
              Open <strong>Connected apps</strong>, then <strong>Ghostline</strong>, then <strong>View app details</strong>, then <strong>Details</strong>.
            </li>
            <li>
              Scroll to <strong>Tools</strong>, select <strong>Enable tools</strong>, confirm <strong>Enable</strong>, and check that <strong>Expose tools to MCP-compatible apps</strong> shows <strong>Enabled</strong>.
            </li>
          </ol>
        </>
      ),
      action: { label: 'Open Administration', url: 'https://admin.atlassian.com' },
    },
    {
      id: 'sampleData',
      ok: items.sampleData?.ok ?? null,
      title: 'Work items with photos to check',
      body: items.sampleData?.ok ? (
        <p>
          {items.sampleData.seeded ? (
            <>
              Sample data is loaded (labels <code className="label-name">ghostline-sample</code> or <code className="label-name">ghostline-seed</code>).
            </>
          ) : (
            'Ghostline has already checked work items on this site.'
          )}
        </p>
      ) : items.sampleData?.error ? (
        <p>{items.sampleData.error}</p>
      ) : (
        <p>
          Attach a before photo to a work item, then capture the after photo in the Ghostline panel. Or open <strong>Ghostline Audit</strong> and select{' '}
          <strong>Load sample data</strong> for a ready-made sample project.
        </p>
      ),
    },
  ];
  const checkable = rows.filter((r) => r.id !== 'mcp');
  const done = checkable.filter((r) => r.ok === true).length;
  const ready = setup && done === checkable.length;
  const nextId = nextSetupStep(setup, checkable);
  const at = setup?.checkedAt ? fmtWhen(setup.checkedAt) : null;

  const description = !setup
    ? 'Everything Ghostline needs to check fixes end to end.'
    : ready
      ? `Ghostline is ready to check fixes. ${done} of ${checkable.length} checks pass${at ? `, checked ${at}` : ''}. Confirm the Rovo tools by hand.`
      : `${done} of ${checkable.length} checks pass${at ? `, checked ${at}` : ''}. Work down the list to finish setup.`;

  return (
    <Section
      id="setup"
      title="Setup checklist"
      description={description}
      aside={
        <button type="button" className="btn btn--subtle" onClick={onReload} disabled={checking}>
          {checking && <Spinner label="Checking setup" />}
          {checking ? 'Checking' : 'Check again'}
        </button>
      }
    >
      {setupError && (
        <div className="scope__error">
          <p className="field__error">
            <Glyph tone="fail" />
            <span>Setup status didn’t load. {setupError.message}</span>
          </p>
          <button type="button" className="btn btn--sm" onClick={onReload} disabled={checking}>
            Try again
          </button>
        </div>
      )}
      {/* The rows render from the first paint (pending until the first result), so the list doesn't grow from a
          one-line placeholder to its full height and push every section below it down. */}
      <ul className={`punch ${ready ? 'is-ready' : ''}`}>
        {rows.map((r, i) => {
          const pendingAll = checking || (!setup && !setupError);
          const tone = pendingAll ? 'pending' : rowTone(r.ok);
          const isNext = !pendingAll && r.id === nextId;
          const word = isNext ? 'Next step' : !setup && tone === 'idle' ? 'Not checked' : STATE_WORD[tone];
          return (
            <li key={r.id} className={`punch__row punch__row--${tone} ${isNext ? 'is-next' : ''}`} style={{ '--i': i }}>
              <StatusDot
                key={`${tone}-${setup?.checkedAt || ''}`}
                ok={pendingAll ? 'pending' : r.ok === false ? 'todo' : r.ok}
                label={word}
                className={pendingAll ? '' : 'ink-in'}
              />
              <div className="punch__body">
                <h3 className="punch__title" id={`setup-${r.id}-title`}>
                  {r.title}
                </h3>
                <div className="punch__text">{r.body}</div>
                {r.extra}
              </div>
              <div className="punch__side">
                <span className={`punch__state punch__state--${tone}`} aria-hidden="true">
                  {word}
                </span>
                {r.action &&
                  (React.isValidElement(r.action) ? (
                    r.action
                  ) : (
                    <a className="btn btn--link" href={r.action.url} onClick={(e) => openUrl(r.action.url, e)} target="_blank" rel="noreferrer">
                      {r.action.label}
                      <ExternalIcon />
                    </a>
                  ))}
              </div>
            </li>
          );
        })}
        {ready && (
          <li
            className={`punch__signoff ${checking ? 'is-pending' : ''}`}
            aria-hidden={checking || undefined}
            key={`signoff-${setup.checkedAt || ''}`}
            style={{ '--i': rows.length }}
          >
            <Glyph tone="pass" className="ink-in" />
            <p>
              <strong>Setup complete.</strong> {signoffLine(data.settings.enforcement, listKeys)}
            </p>
          </li>
        )}
      </ul>
    </Section>
  );
}

/* ============================================================================================= */
/* Done gate (enforcement)                                                                        */
/* ============================================================================================= */

function GateState({ blocked, children }) {
  return (
    <span className={`gate ${blocked ? 'gate--blocked' : 'gate--open'}`}>
      {blocked ? <LockIcon /> : <OpenLockIcon />}
      {children}
    </span>
  );
}

export function EnforcementSection({ draft, setDraft, data, projects, projectsError, onReloadProjects = null, ruleOn = null, errors, aside = null }) {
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
  const showFilter = (projects?.length || 0) > 6;

  return (
    <Section id="enforcement" title="Done gate" description="Where Ghostline’s proof-of-fix rule blocks Done until an after photo shows the fix." aside={aside}>
      <Field as="fieldset" label="Where Done is blocked" error={errors.projects} errorId="projects-error">
        <div className="seg" role="radiogroup" aria-label="Where Done is blocked">
          {[
            { on: e.allProjects, text: 'Every project with the rule', value: true },
            { on: !e.allProjects, text: `Selected projects${!e.allProjects && e.projects.length ? ` (${e.projects.length})` : ''}`, value: false },
          ].map((o) => (
            <label key={String(o.value)} className={`seg__opt ${o.on ? 'is-on' : ''}`}>
              <input type="radio" name="allProjects" checked={o.on} onChange={() => set({ allProjects: o.value })} />
              <span>{o.text}</span>
            </label>
          ))}
        </div>
      </Field>
      {ruleOn === false && (
        <p className="field__hint gate-norule">
          <Glyph tone="fail" /> No workflow has the Done gate rule yet, so nothing is blocked.
        </p>
      )}

      <div className="scope">
        {showFilter && !e.allProjects && (
          <div className="scope__bar">
            <input className="input search" type="search" placeholder="Filter projects" value={q} onChange={(ev) => setQ(ev.target.value)} aria-label="Filter projects" />
          </div>
        )}
        {projects === null ? (
          <LoadingBlock label="Loading projects" />
        ) : projectsError ? (
          <div className="scope__error">
            <p className="field__error">
              <Glyph tone="fail" />
              <span>Projects didn’t load. {projectsError.message}</span>
            </p>
            {onReloadProjects && (
              <button type="button" className="btn btn--sm" onClick={onReloadProjects}>
                Try again
              </button>
            )}
          </div>
        ) : (
          <ul className="scope__list" aria-label={e.allProjects ? 'Projects' : 'Select projects'}>
            {(e.allProjects ? projects : filtered).map((p) => {
              const on = e.allProjects || selected.has(p.key);
              const gate = projectGate({ on, ruleOn, allProjects: e.allProjects });
              const inner = (
                <>
                  <span className="key">{p.key}</span>
                  <span className="scope__name">{p.name}</span>
                  <GateState blocked={gate.blocked}>{gate.text}</GateState>
                </>
              );
              return (
                <li key={p.key}>
                  {e.allProjects ? (
                    <div className="scope__row is-on">
                      <span className="scope__check" aria-hidden="true" />
                      {inner}
                    </div>
                  ) : (
                    <label className={`scope__row ${on ? 'is-on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(p.key)}
                        aria-invalid={errors.projects ? true : undefined}
                        aria-describedby={errors.projects ? 'projects-error' : undefined}
                      />
                      {inner}
                    </label>
                  )}
                </li>
              );
            })}
            {!e.allProjects &&
              unknown.map((k) => (
                <li key={k}>
                  <label className="scope__row is-on">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => toggle(k)}
                      aria-invalid={errors.projects ? true : undefined}
                      aria-describedby={errors.projects ? 'projects-error' : undefined}
                    />
                    <span className="key">{k}</span>
                    <span className="scope__name scope__name--muted">Not visible to you</span>
                    {(() => {
                      const gate = projectGate({ on: true, ruleOn, allProjects: false });
                      return <GateState blocked={gate.blocked}>{gate.text}</GateState>;
                    })()}
                  </label>
                </li>
              ))}
            {!e.allProjects && !filtered.length && !unknown.length && <li className="scope__empty">No projects match “{q}”.</li>}
          </ul>
        )}
        <p className="field__hint">
          {e.allProjects
            ? 'Workflows without the Ghostline rule are never blocked. '
            : 'Projects outside the gate are still checked when a technician verifies a fix, and still use Claude. Ghostline shows the verdict but never blocks Done there. '}
          The gate only works on workflows that have the rule (see the setup checklist).
        </p>
      </div>

      <Field as="fieldset" label="When Ghostline isn’t sure" error={errors.uncertainPolicy}>
        <div className="policy" role="radiogroup" aria-label="When Ghostline isn’t sure">
          {[
            {
              id: 'block',
              title: 'Block Done until a reviewer decides',
              body: 'The work item waits in the review queue in Ghostline Audit. Safest for regulated work.',
              blocked: true,
              outcome: 'Done blocked',
              tag: 'Recommended',
            },
            {
              id: 'allow',
              title: 'Allow Done, keep it in the review queue',
              body: (
                <>
                  The technician can close the work item. It keeps the Needs review status until a reviewer decides. Find these with{' '}
                  <code>ghostlineStatus = uncertain</code>.
                </>
              ),
              blocked: false,
              outcome: 'Done allowed',
            },
          ].map((c) => (
            <label key={c.id} className={`policy__opt ${e.uncertainPolicy === c.id ? 'is-on' : ''}`}>
              <input type="radio" name="uncertainPolicy" value={c.id} checked={e.uncertainPolicy === c.id} onChange={() => set({ uncertainPolicy: c.id })} />
              <span className="policy__text">
                <span className="policy__title">
                  {c.title}
                  {c.tag && <span className="policy__tag">{c.tag}</span>}
                </span>
                <span className="policy__body">{c.body}</span>
              </span>
              <span className="policy__outcome" aria-hidden="true">
                <span className="policy__verdict">
                  <Glyph tone="review" /> Needs review
                </span>
                <GateState blocked={c.blocked}>{c.outcome}</GateState>
              </span>
            </label>
          ))}
        </div>
      </Field>

      <Field
        label="Exemption label"
        htmlFor="exemptLabel"
        error={errors.exemptLabel}
        errorId="exemptLabel-error"
        hint={
          <>
            Work items with this label skip the gate, for emergencies or work that can’t be photographed. Find them with{' '}
            <code>labels = {e.exemptLabel || '…'}</code>.{' '}
            {e.exemptLabel !== data.defaults.enforcement.exemptLabel && (
              <>
                The built-in <code>{data.defaults.enforcement.exemptLabel}</code> label keeps working too.
              </>
            )}
          </>
        }
      >
        <input
          id="exemptLabel"
          className="input input--md"
          value={e.exemptLabel}
          onChange={(ev) => set({ exemptLabel: ev.target.value.replace(/\s+/g, '-') })}
          maxLength={255}
          spellCheck={false}
          aria-invalid={errors.exemptLabel ? true : undefined}
          aria-describedby={errors.exemptLabel ? 'exemptLabel-error' : undefined}
        />
      </Field>
    </Section>
  );
}

/* ============================================================================================= */
/* When to ask a reviewer (pass threshold + calibration readout)                                  */
/* ============================================================================================= */

function NumberField({ id, label, hint, value, onChange, limits, unit, error }) {
  const [min, max] = limits || [0, 100];
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error} errorId={`${id}-error`}>
      <span className="num-input">
        <input
          id={id}
          className="input input--num"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error ${id}-range` : `${id}-range`}
        />
        {unit && <span className="num-input__unit">{unit}</span>}
        <span className="num-input__range" id={`${id}-range`}>
          {min} to {max}
        </span>
      </span>
    </Field>
  );
}

/** The calibration table loads at most this many projects at once (resolver MAX_CALIBRATION_PROJECTS). */
export const CALIBRATION_PAGE = 30;

/** One sentence that tells the reviewer-decision story behind a project's bar. */
export function calibrationStory(c, base) {
  if (c.error) return c.error;
  const thr = Number(c.threshold);
  const total = Number(c.total) || 0;
  if (!c.calibrated) {
    if (!total) return c.resetAt ? `Reset ${fmtWhen(c.resetAt)}. No reviewer decisions since, so the bar sits at the minimum.` : 'No reviewer decisions yet. The bar starts moving after 3.';
    return `${total} reviewer decision${total === 1 ? '' : 's'} so far. The bar starts moving after 3.`;
  }
  const parts = [];
  const decided = Number.isFinite(Number(c.decided)) ? Number(c.decided) : total;
  if (c.agreementRate != null && decided > 0) {
    parts.push(`Reviewers agreed with ${Math.round(c.agreementRate * decided)} of ${decided} of Ghostline’s own calls`);
  }
  if (Number(c.uncertainReviewed) > 0) {
    parts.push(`approved ${c.uncertainApproved || 0} of ${c.uncertainReviewed} fixes it sent to review`);
  }
  const lead = parts.length ? `${parts.join(' and ')}. ` : `${total} reviewer decisions. `;
  const delta = thr - Number(base);
  const move = !Number.isFinite(delta) || delta === 0 ? `The bar stays at ${thr}%.` : delta > 0 ? `The bar rose ${delta} points to ${thr}%.` : `The bar eased ${-delta} points to ${thr}%.`;
  return lead + move;
}

export function ThresholdsSection({ draft, setDraft, data, projects, savedPassMin, errors, toast, aside = null }) {
  const t = draft.thresholds;
  const limits = data.limits;
  const set = (k, v) => setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, [k]: v } }));
  const [cals, setCals] = useState(null);
  const [calError, setCalError] = useState(null);
  const [calLoading, setCalLoading] = useState(false);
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

  // Each read gets an id; only the latest one may write, so a slow earlier answer can't replace a newer one.
  const loadSeq = useRef(0);
  const load = async () => {
    const seq = ++loadSeq.current;
    setCalError(null);
    setCalLoading(true);
    try {
      const r = await api.getCalibrations(candidateKeys);
      if (seq === loadSeq.current) setCals(r.calibrations || []);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setCalError(e);
      setCals([]);
    } finally {
      if (seq === loadSeq.current) setCalLoading(false);
    }
  };

  // Read the calibration once the project list is known, and again whenever the Done gate projects (or the
  // search) change, so the list always shows the projects in the gate. getCalibrations only reads.
  const keysSig = candidateKeys.join(',');
  useEffect(() => {
    if (projects === null) return undefined;
    if (!candidateKeys.length) {
      loadSeq.current += 1; // drop any read still in flight
      setCals(null);
      setCalError(null);
      setCalLoading(false);
      return undefined;
    }
    const timer = setTimeout(load, calQ ? 300 : 0); // let typing in the search box settle
    return () => clearTimeout(timer);
  }, [projects, keysSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // The rows' bars are computed by the server against the minimum saved at the time: after a save that
  // changed it, read them again (otherwise they compare old bars with the new minimum).
  const lastSavedMin = useRef(savedPassMin);
  useEffect(() => {
    if (lastSavedMin.current === savedPassMin) return;
    lastSavedMin.current = savedPassMin;
    if (cals !== null && candidateKeys.length) load();
  }, [savedPassMin]); // eslint-disable-line react-hooks/exhaustive-deps

  // The inline confirm replaces the row's Reset button: put focus back on it when the confirm closes,
  // so keyboard users don't land at the top of the page.
  const focusReset = (key) => requestAnimationFrame(() => document.getElementById(`calib-reset-${key}`)?.focus());
  const cancelReset = (key) => {
    setConfirmKey(null);
    focusReset(key);
  };
  const reset = async (key) => {
    setBusyKey(key);
    setConfirmKey(null);
    try {
      const r = await api.resetCalibration(key);
      setCals((list) => (list || []).map((c) => (c.projectKey === key ? { projectKey: key, ...(r.calibration || {}), resetAt: r.resetAt } : c)));
      toast('success', `Calibration for ${key} reset`);
    } catch (e) {
      toast('error', `Calibration for ${key} not reset. ${e.message}`);
    } finally {
      setBusyKey(null);
      focusReset(key);
    }
  };

  const passMin = Number(t.passMinConfidence);
  const saved = Number(savedPassMin);
  const name = (key) => projects?.find((p) => p.key === key)?.name || key;

  return (
    <Section
      id="thresholds"
      title="When to ask a reviewer"
      description="Ghostline passes a fix on its own only when it is at least this sure about all three questions: same place, fixed, and matches the comment. Anything less waits for a reviewer."
      aside={aside}
    >
      <div className={`field thr-field ${errors.passMinConfidence ? 'field--error' : ''}`}>
        <div className="thr-field__head">
          <label className="field__label" htmlFor="passMinNum">
            Minimum certainty to pass on its own
          </label>
          <span className="num-input">
            <input
              id="passMinNum"
              className="input input--num"
              type="number"
              min={limits.passMinConfidence[0]}
              max={limits.passMinConfidence[1]}
              value={t.passMinConfidence}
              onChange={(e) => set('passMinConfidence', e.target.value)}
              aria-invalid={errors.passMinConfidence ? true : undefined}
              aria-describedby={errors.passMinConfidence ? 'passMin-error passMin-help' : 'passMin-help'}
            />
            <span className="num-input__unit">%</span>
          </span>
        </div>
        <ThresholdControl
          id="passMin"
          value={t.passMinConfidence}
          savedValue={savedPassMin}
          limits={limits.passMinConfidence}
          onChange={(v) => set('passMinConfidence', v)}
          describedBy="passMin-help"
        />
        {errors.passMinConfidence && (
          <p className="field__error" id="passMin-error">
            <Glyph tone="fail" />
            <span>{errors.passMinConfidence}</span>
          </p>
        )}
        <p className="field__hint" id="passMin-help">
          Default {data.defaults.thresholds.passMinConfidence}%{Number.isFinite(saved) && saved !== passMin ? `, saved ${saved}% (the dashed tick)` : ''}. The example fixes are
          illustrations. When Ghostline is sure the problem is still there, it fails the fix on its own, whatever this setting.
        </p>
      </div>

      <div className="calib">
        <div className="calib__head">
          <div>
            <h3>How reviewer decisions moved the bar</h3>
            <p className="calib__lede">
              Every Approve fix or Reject fix in the review queue tunes the project it belongs to. After 3 decisions, a project whose reviewers often overrule Ghostline gets
              a higher bar than this minimum, and one whose reviewers agree gets a lower one.
            </p>
          </div>
          <span className="calib__tools">
            {allCandidateKeys.length > CALIBRATION_PAGE && (
              <input
                className="input search"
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
            <button type="button" className="btn btn--subtle" onClick={load} disabled={!candidateKeys.length || calLoading}>
              {calLoading && <Spinner label="Loading calibration" />}
              {cals ? 'Refresh' : 'Load calibration'}
            </button>
          </span>
        </div>
        {truncated && (
          <p className="field__hint">
            Showing {candidateKeys.length} of {matchingKeys.length} {calQ.trim() ? 'matching' : 'gated'} projects. Search by key or name to see the others.
          </p>
        )}
        {calQ.trim() && !matchingKeys.length && <p className="field__hint">No gated project matches “{calQ}”.</p>}
        {passMin !== saved && cals && cals.length > 0 && <p className="field__hint">These bars use the saved minimum of {saved}%. Save to recalculate.</p>}
        {calError && (
          <div className="scope__error">
            <p className="field__error">
              <Glyph tone="fail" />
              <span>Calibration didn’t load. {calError.message}</span>
            </p>
            <button type="button" className="btn btn--sm" onClick={load} disabled={calLoading}>
              Try again
            </button>
          </div>
        )}
        {!cals ? (
          calLoading ? (
            <LoadingBlock label="Reading reviewer decisions" />
          ) : (
            <p className="field__hint">{candidateKeys.length ? 'Load calibration to see each project’s bar.' : 'Select at least one project for the Done gate to see its calibration.'}</p>
          )
        ) : cals.length === 0 ? (
          !calError && <p className="field__hint">No projects to show.</p>
        ) : (
          <ul className="calib__list">
            {cals.map((c) => {
              const thr = Number(c.threshold);
              return (
                <li key={c.projectKey} className={`calib__row${confirmKey === c.projectKey ? ' is-confirming' : ''}`}>
                  <span className="calib__project">
                    <span className="key">{c.projectKey}</span>
                    <span className="calib__name">{name(c.projectKey)}</span>
                  </span>
                  <span className="calib__meter">
                    {c.error ? (
                      <span className="calib__value calib__value--none">–</span>
                    ) : (
                      <>
                        <MiniRuler
                          value={thr}
                          base={saved}
                          lo={limits.passMinConfidence[0]}
                          label={`${c.projectKey} bar at ${thr}%, site minimum ${saved}%`}
                        />
                        <span className="calib__value" data-gl-numeric>
                          {thr}%
                        </span>
                      </>
                    )}
                  </span>
                  <p className="calib__story">{calibrationStory(c, saved)}</p>
                  <span className="calib__action">
                    {confirmKey === c.projectKey ? (
                      <span
                        className="confirm-inline"
                        role="group"
                        aria-label={`Reset calibration for ${c.projectKey}`}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Escape') {
                            ev.stopPropagation();
                            cancelReset(c.projectKey);
                          }
                        }}
                      >
                        <span>Ignore past decisions?</span>
                        <button type="button" className="btn btn--sm btn--danger" onClick={() => reset(c.projectKey)}>
                          Reset
                        </button>
                        <button type="button" className="btn btn--sm btn--subtle" onClick={() => cancelReset(c.projectKey)} autoFocus>
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        id={`calib-reset-${c.projectKey}`}
                        type="button"
                        className="btn btn--sm btn--subtle"
                        disabled={busyKey === c.projectKey || (!c.total && !c.resetAt)}
                        onClick={() => setConfirmKey(c.projectKey)}
                        aria-label={`Reset calibration for ${c.projectKey}`}
                      >
                        {busyKey === c.projectKey ? <Spinner label="Resetting" /> : 'Reset'}
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <p className="field__hint">Reset keeps the reviewer history for audits. Calibration simply starts counting again from now.</p>
      </div>
    </Section>
  );
}

/* ============================================================================================= */
/* Photo checks (forensic thresholds; same draft slice as the pass threshold)                     */
/* ============================================================================================= */

export function ForensicsSection({ draft, setDraft, data, errors, aside = null }) {
  const t = draft.thresholds;
  const limits = data.limits;
  const set = (k, v) => setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, [k]: v } }));
  return (
    <Section
      id="forensics"
      title="Photo checks"
      description="Checks on the photo files themselves. They need no AI, can’t be argued with, and run before the visual check. Similarity is scored out of 64: 0 means the same picture."
      aside={aside}
    >
      <div className="forensics">
        <NumberField
          id="dhashIdentical"
          label="After photo is the before photo"
          hint="Fails when the after photo is within this many points of the before photo. Lower is stricter."
          value={t.dhashIdentical}
          onChange={(v) => set('dhashIdentical', v)}
          limits={limits.dhashIdentical}
          unit="of 64"
          error={errors.dhashIdentical}
        />
        <NumberField
          id="dhashReused"
          label="Photo reused from another work item"
          hint="Warns when the after photo is this close to a photo on any other work item. Fails at the “After photo is the before photo” distance or closer."
          value={t.dhashReused}
          onChange={(v) => set('dhashReused', v)}
          limits={limits.dhashReused}
          unit="of 64"
          error={errors.dhashReused}
        />
        <NumberField
          id="dhashRecurrence"
          label="Problem came back"
          hint="Earlier Done work items this close to a new before photo are checked for the same problem returning."
          value={t.dhashRecurrence}
          onChange={(v) => set('dhashRecurrence', v)}
          limits={limits.dhashRecurrence}
          unit="of 64"
          error={errors.dhashRecurrence}
        />
        <NumberField
          id="gpsMaxMeters"
          label="GPS far from the before photo"
          hint="Warns when the before and after photos were taken further apart than this."
          value={t.gpsMaxMeters}
          onChange={(v) => set('gpsMaxMeters', v)}
          limits={limits.gpsMaxMeters}
          unit="meters"
          error={errors.gpsMaxMeters}
        />
      </div>
    </Section>
  );
}

/* ============================================================================================= */
/* Visual check (models)                                                                          */
/* ============================================================================================= */

export function ModelsSection({ draft, setDraft, data, aside = null }) {
  const set = (mode, id) => setDraft((d) => ({ ...d, models: { ...d.models, [mode]: id } }));
  const env = data.envModels || {};
  const contract = data.contractModels || {};
  const optionLabel = (id) => data.modelOptions.find((o) => o.id === id)?.label || id;
  return (
    <Section
      id="models"
      title="Visual check"
      description="Which Claude model looks at the photos. Live verification runs when a technician verifies a fix. Audits re-check closed work items in bulk."
      aside={aside}
    >
      {['live', 'audit'].map((mode) => {
        const chosen = draft.models[mode] ?? null;
        const variable = mode === 'audit' ? 'GHOSTLINE_MODEL_AUDIT' : 'GHOSTLINE_MODEL_LIVE';
        const autoModel = env[mode] || contract[mode] || null;
        const autoOption = data.modelOptions.find((o) => o.id === autoModel);
        const autoEst = autoOption ? estimateVerificationCost(autoOption) : null;
        const per = mode === 'audit' ? 'per work item' : 'per verification';
        const eff = data.effectiveModels?.[mode];
        const pending = eff && chosen !== (eff.source === 'settings' ? eff.model : null);
        return (
          <Field key={mode} as="fieldset" label={ROLE_LABEL[mode]}>
            <div className="models" role="radiogroup" aria-label={`${ROLE_LABEL[mode]} model`}>
              <label className={`models__opt ${chosen === null ? 'is-on' : ''}`}>
                <input type="radio" name={`model-${mode}`} value="" checked={chosen === null} onChange={() => set(mode, null)} />
                <span className="models__name">{env[mode] ? 'Use the Forge variable' : 'Ghostline default'}</span>
                <span className="models__tier">
                  {autoModel ? optionLabel(autoModel) : 'Default model'}, {env[mode] ? 'set with forge variables' : 'follows Ghostline updates'}
                </span>
                <span className="models__est" data-gl-numeric>
                  {autoEst != null && (
                    <>
                      {fmtEst(autoEst)} <span className="models__per">{per}</span>
                    </>
                  )}
                </span>
              </label>
              {data.modelOptions.map((o) => {
                const est = estimateVerificationCost(o);
                const on = chosen === o.id;
                return (
                  <label key={o.id} className={`models__opt ${on ? 'is-on' : ''}`}>
                    <input type="radio" name={`model-${mode}`} value={o.id} checked={on} onChange={() => set(mode, o.id)} />
                    <span className="models__name">{o.label}</span>
                    <span className="models__tier" data-gl-numeric>
                      {o.tier.replace(' / ', ' and ').replace(/^./, (c) => c.toUpperCase())}, ${o.inputPerMTok} in and ${o.outputPerMTok} out per million tokens
                    </span>
                    <span className="models__est" data-gl-numeric>
                      {fmtEst(est)} <span className="models__per">{per}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {env[mode] && (
              <p className="field__hint">
                Forge variable <code>{variable}</code> is <code>{env[mode]}</code>.
                {chosen === null ? ' It is in use.' : ' The model picked here overrides it. Select “Use the Forge variable” to follow it again.'}
              </p>
            )}
            {eff && (
              <p className="field__hint">
                In use now: <strong>{optionLabel(eff.model)}</strong>, {SOURCE_LABEL[eff.source] || eff.source}.{pending ? ' Your choice applies after you save.' : ''}
              </p>
            )}
          </Field>
        );
      })}
      <p className="field__hint">
        If the chosen model is unavailable, Ghostline retries on {data.modelOptions.find((o) => o.id === data.effectiveModels?.fallback)?.label || 'the fallback model'}. Prices per
        verification are estimates for a typical photo pair. Usage below shows real spend.
      </p>
    </Section>
  );
}

/* ============================================================================================= */
/* Usage                                                                                          */
/* ============================================================================================= */

function Change({ now, before, fmt = (x) => x }) {
  if (before == null || now == null || !Number.isFinite(Number(before)) || Number(before) === 0) return <span className="usage__change">–</span>;
  const pct = Math.round(((Number(now) - Number(before)) / Number(before)) * 100);
  return (
    <span className="usage__change" title={`Last month: ${fmt(before)}`}>
      {!pct ? 'Same' : `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct)}%`}
    </span>
  );
}

/** This month's spend against the saved budget: a plain line, or a review / fail notice row from 80%. */
function BudgetReadout({ usage, savedBudget }) {
  if (!usage?.budget) return null;
  const line = budgetLine({ spentUsd: usage.budget.spentUsd, budgetUsd: savedBudget, month: usage.budget.month || usage.current?.month });
  if (!line.warn) {
    return (
      <p className="budget__line" data-gl-numeric>
        <strong>{line.head}</strong> {line.rest}
      </p>
    );
  }
  return (
    <div className="notice budget__notice" role="status" data-gl-numeric>
      <Glyph tone={line.tone} />
      <p className="notice__text">
        <strong>{line.head}</strong> {line.rest}
      </p>
    </div>
  );
}

/** The two spend limits (settings.thresholds; same draft slice and Save as the other thresholds). */
function SpendLimits({ draft, setDraft, data, errors }) {
  const t = draft.thresholds;
  const set = (k, v) => setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, [k]: v } }));
  return (
    <div className="forensics budget__limits">
      <NumberField
        id="monthlyBudgetUsd"
        label="Monthly AI budget"
        hint="When this site’s Claude spend reaches it, the visual check pauses until next month and verdicts go to a reviewer. Photo checks keep running. 0 means no limit."
        value={t.monthlyBudgetUsd}
        onChange={(v) => set('monthlyBudgetUsd', v)}
        limits={data.limits.monthlyBudgetUsd}
        unit="USD"
        error={errors.monthlyBudgetUsd}
      />
      <NumberField
        id="maxAuditItems"
        label="Most work items per audit"
        hint="An audit checks at most this many Done work items, the most recently fixed first."
        value={t.maxAuditItems}
        onChange={(v) => set('maxAuditItems', v)}
        limits={data.limits.maxAuditItems}
        unit="items"
        error={errors.maxAuditItems}
      />
    </div>
  );
}

export function UsageSection({ usage, usageError, loading = false, onReload, modelOptions, draft = null, setDraft = null, data = null, errors = {}, saveAside = null }) {
  const limitsOn = Boolean(draft && setDraft && data?.limits?.monthlyBudgetUsd && data?.limits?.maxAuditItems);
  const spendLimits = limitsOn ? <SpendLimits draft={draft} setDraft={setDraft} data={data} errors={errors} /> : null;
  const readout = <BudgetReadout usage={usage} savedBudget={data?.settings?.thresholds?.monthlyBudgetUsd ?? usage?.budget?.budgetUsd} />;
  const cur = usage?.current;
  const prev = usage?.previous;
  const label = (id) => modelOptions.find((o) => o.id === id)?.label || id;
  const monthName = cur ? fmtMonth(cur.month, { month: 'long' }) : '';
  const prevName = prev ? fmtMonth(prev.month, { month: 'long' }) : 'Last month';
  const nothing = cur && !cur.verifications && !cur.auditItems && !cur.calls;
  const rows = cur
    ? [
        { label: 'Live verifications', now: cur.verifications, before: prev?.verifications, fmt: fmtInt },
        { label: 'Audit work items', now: cur.auditItems || 0, before: prev?.auditItems, fmt: fmtInt },
        { label: 'Average time to verdict', now: cur.avgLatencyMs, before: prev?.avgLatencyMs, fmt: fmtMs, note: 'live only' },
        { label: 'Claude calls', now: cur.calls, before: prev?.calls, fmt: fmtInt },
        { label: 'Tokens read', now: cur.inputTokens, before: prev?.inputTokens, fmt: fmtInt },
        { label: 'Tokens written', now: cur.outputTokens, before: prev?.outputTokens, fmt: fmtInt },
        { label: 'Estimated cost', now: cur.estimatedCostUsd, before: prev?.estimatedCostUsd, fmt: (n) => fmtUsd(n) },
        { label: 'Cost per verdict', now: cur.costPerVerificationUsd, before: prev?.costPerVerificationUsd, fmt: (n) => fmtUsd(n, 3), note: 'live and audit' },
      ]
    : [];
  return (
    <Section
      id="usage"
      title="Usage"
      description={cur ? `${fmtMonth(cur.month)} so far, compared with ${prevName}.` : 'Verifications and Claude spend this month.'}
      aside={
        <>
          {saveAside}
          <button type="button" className="btn btn--subtle" onClick={onReload} disabled={loading}>
            {loading && <Spinner label="Refreshing usage" />}
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </>
      }
    >
      {usageError ? (
        <>
          <div className="scope__error">
            <p className="field__error">
              <Glyph tone="fail" />
              <span>Usage didn’t load. {usageError.message}</span>
            </p>
            <button type="button" className="btn btn--sm" onClick={onReload} disabled={loading}>
              Try again
            </button>
          </div>
          {spendLimits}
        </>
      ) : !usage ? (
        <>
          <LoadingBlock label="Loading usage" />
          {spendLimits}
        </>
      ) : nothing ? (
        <>
          <p className="usage__lede">No Claude use recorded in {monthName} yet. Counts start with the first verification.</p>
          {readout}
          {spendLimits}
        </>
      ) : (
        <>
          <p className="usage__lede" data-gl-numeric>
            {fmtInt(cur.verifications)} live verification{cur.verifications === 1 ? '' : 's'}
            {cur.auditItems ? ` and ${fmtInt(cur.auditItems)} audit work item${cur.auditItems === 1 ? '' : 's'}` : ''} in {monthName} so far, about {fmtUsd(cur.estimatedCostUsd)} of
            Claude use.
          </p>
          {readout}
          {spendLimits}
          <div className="table-wrap" role="region" aria-label="Usage this month compared with last month" tabIndex={0}>
            <table className="ruled usage">
              <caption className="gl-visually-hidden">Usage this month compared with last month</caption>
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col" className="num">
                    {monthName}
                  </th>
                  <th scope="col" className="num">
                    {prevName}
                  </th>
                  <th scope="col" className="num">
                    Change
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row">
                      {r.label}
                      {r.note && <span className="usage__note">, {r.note}</span>}
                    </th>
                    <td className="num">{r.fmt(r.now)}</td>
                    <td className="num usage__prev">{r.before == null ? '–' : r.fmt(r.before)}</td>
                    <td className="num">
                      <Change now={r.now} before={r.before} fmt={r.fmt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cur.byModel?.length > 0 && (
            <div className="table-wrap" role="region" aria-label={`Usage by model, ${monthName}`} tabIndex={0}>
              <table className="ruled">
                <caption className="ruled__caption">By model, {monthName}</caption>
                <thead>
                  <tr>
                    <th scope="col">Model</th>
                    <th scope="col" className="num">
                      Calls
                    </th>
                    <th scope="col" className="num">
                      Tokens read
                    </th>
                    <th scope="col" className="num">
                      Tokens written
                    </th>
                    <th scope="col" className="num">
                      Estimated cost
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cur.byModel.map((m) => (
                    <tr key={m.model}>
                      <th scope="row">{label(m.model)}</th>
                      <td className="num">{fmtInt(m.calls)}</td>
                      <td className="num">{fmtInt(m.inputTokens)}</td>
                      <td className="num">{fmtInt(m.outputTokens)}</td>
                      <td className="num">{fmtUsd(m.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {cur.partial && <p className="field__hint">Very busy month: totals include the first {fmtInt(4000)} recorded jobs only.</p>}
        </>
      )}
      <p className="field__hint">Costs are estimated from token counts at Anthropic list prices. Your Anthropic invoice is the final word.</p>
    </Section>
  );
}

