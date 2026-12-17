import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import {
  DEFAULT_WINDOW,
  POLL_MS,
  VERDICT_META,
  WINDOWS,
  assigneeBreakdown,
  buildRecurrenceChains,
  computeHeadline,
  filterItems,
  formatPct,
  isRunActive,
  normalizeClusters,
  normalizeItem,
  relativeTime,
  runProgress,
  sortItems,
} from '../lib/report.js';
import { AssigneeChart } from './AssigneeChart.jsx';
import { ItemDetail } from './ItemDetail.jsx';
import { RecurrenceChains, ReusedClusters } from './Insights.jsx';
import { PublishReportButton } from './PublishReportButton.jsx';
import { ConfidenceMeter, EmptyState, ErrorBanner, FlagChip, IssueKey, LoadingBlock, ProgressBar, VerdictPill, useNow } from './ui.jsx';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'fail', label: VERDICT_META.fail.label },
  { id: 'uncertain', label: VERDICT_META.uncertain.label },
  { id: 'pass', label: VERDICT_META.pass.label },
  { id: 'flagged', label: 'Forensic flags' },
  { id: 'reused', label: 'Reused photo' },
  { id: 'recurring', label: 'Came back' },
  { id: 'skipped', label: VERDICT_META.skipped.label },
];

const PAGE = 25;

export function AuditTab({ projectKey, projectName, toast, onOpenReview }) {
  const [report, setReport] = useState(null); // { run, items, summary }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [days, setDays] = useState(DEFAULT_WINDOW);
  const [starting, setStarting] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [assignee, setAssignee] = useState(null);
  const [openKey, setOpenKey] = useState(null);
  const [scrollToOpen, setScrollToOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pollRef = useRef(null);
  const reqRef = useRef(0);
  const now = useNow();

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!projectKey) return;
      const req = ++reqRef.current;
      if (!quiet) setLoading(true);
      try {
        const r = await api.getAuditReport(projectKey);
        if (req !== reqRef.current) return;
        setReport(r || { run: null, items: [], summary: {} });
        setError(null);
      } catch (e) {
        if (req !== reqRef.current) return;
        // a failed background poll shouldn't wipe a good report; surface it quietly
        if (quiet) setError(e);
        else {
          setError(e);
          setReport(null);
        }
      } finally {
        if (req === reqRef.current && !quiet) setLoading(false);
      }
    },
    [projectKey],
  );

  // (Re)load when the project changes.
  useEffect(() => {
    setReport(null);
    setFilter('all');
    setQuery('');
    setAssignee(null);
    setOpenKey(null);
    setPage(1);
    load();
  }, [load]);

  const run = report?.run || null;
  const active = isRunActive(run);

  // Poll every 3s while the run is queued/running; stop when it finishes.
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    const tick = async () => {
      await load({ quiet: true });
      if (!cancelled) pollRef.current = setTimeout(tick, POLL_MS);
    };
    pollRef.current = setTimeout(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(pollRef.current);
    };
  }, [active, load]);

  // Toast when a run we were watching completes.
  const prevState = useRef(run?.state);
  useEffect(() => {
    const prev = prevState.current;
    prevState.current = run?.state;
    if ((prev === 'running' || prev === 'queued') && run?.state === 'done') toast?.('success', `Audit of ${projectKey} finished.`);
    if ((prev === 'running' || prev === 'queued') && run?.state === 'error') toast?.('error', `Audit of ${projectKey} stopped with an error.`);
  }, [run?.state, projectKey, toast]);

  useEffect(() => {
    if (run?.days && WINDOWS.includes(Number(run.days))) setDays(Number(run.days));
  }, [run?.id, run?.days]);

  const startRun = async () => {
    setStarting(true);
    try {
      const res = await api.startAudit(projectKey, days);
      const newRun = res?.run || res;
      setReport({ run: newRun, items: [], summary: {} });
      setError(null);
      toast?.('info', `Auditing ${projectKey}: last ${days} days of Done work items.`);
    } catch (e) {
      toast?.('error', e.message);
    } finally {
      setStarting(false);
    }
  };

  const items = useMemo(() => sortItems((report?.items || []).map(normalizeItem)), [report?.items]);
  const itemsByKey = useMemo(() => new Map(items.map((it) => [it.issueKey, it])), [items]);
  const headline = useMemo(() => computeHeadline({ run, items, summary: report?.summary || {} }), [run, items, report?.summary]);
  const assignees = useMemo(() => assigneeBreakdown(items, report?.summary?.byAssignee), [items, report?.summary?.byAssignee]);
  const chains = useMemo(() => buildRecurrenceChains(report?.summary?.recurrences, items), [report?.summary?.recurrences, items]);
  const clusters = useMemo(() => normalizeClusters(report?.summary?.reusedClusters), [report?.summary?.reusedClusters]);
  const filtered = useMemo(() => filterItems(items, { verdict: filter, query, assignee }), [items, filter, query, assignee]);
  const filterCounts = useMemo(() => {
    const c = {};
    for (const f of FILTERS) c[f.id] = filterItems(items, { verdict: f.id, query, assignee }).length;
    return c;
  }, [items, query, assignee]);

  const pendingPage = useRef(null);
  useEffect(() => {
    setPage(pendingPage.current || 1);
    pendingPage.current = null;
  }, [filter, query, assignee]);

  const closeDetail = useCallback(() => setOpenKey(null), []);
  const toggleRow = (key) => {
    setScrollToOpen(false);
    setOpenKey((cur) => (cur === key ? null : key));
  };
  // From the chains / clusters cards: clear filters, page to the row, expand it and scroll to it.
  const revealItem = (it) => {
    setFilter('all');
    setQuery('');
    setAssignee(null);
    const idx = items.findIndex((x) => x.issueKey === it.issueKey);
    const target = Math.max(1, Math.ceil((idx + 1) / PAGE));
    pendingPage.current = target;
    setPage(target);
    setScrollToOpen(true);
    setOpenKey(it.issueKey);
  };

  if (!projectKey) {
    return (
      <EmptyState title="Pick a project to audit">
        <p>Choose a Jira project above. Ghostline will look back over its closed work items that have before and after photos.</p>
      </EmptyState>
    );
  }

  const controls = (
    <div className="runbar">
      <div className="runbar__field">
        <span className="runbar__label">Look back</span>
        <div className="seg" role="radiogroup" aria-label="Audit window">
          {WINDOWS.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} className={`seg__btn ${days === d ? 'is-on' : ''}`} onClick={() => setDays(d)} disabled={active}>
              {d === 365 ? '1 year' : `${d} days`}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="btn btn--primary" onClick={startRun} disabled={starting || active}>
        {active ? 'Audit running…' : starting ? 'Starting…' : run ? 'Run new audit' : 'Run audit'}
      </button>
      {run && !active && (
        <span className="muted small">
          Last run {relativeTime(run.finishedAt || run.startedAt, now)} · {run.days} days · {run.total ?? 0} closed work items found
        </span>
      )}
      {run && !active && <PublishReportButton projectKey={projectKey} toast={toast} />}
    </div>
  );

  if (loading && !report) {
    return (
      <>
        {controls}
        <LoadingBlock label={`Loading the latest audit for ${projectKey}…`} />
      </>
    );
  }

  if (error && !report) {
    return (
      <>
        {controls}
        <ErrorBanner error={error} onRetry={() => load()} />
      </>
    );
  }

  if (!run) {
    return (
      <>
        {controls}
        <EmptyState title={`No audit yet for ${projectName || projectKey}`}>
          <p>
            “Done” usually means somebody <em>said</em> it’s fixed. A Ghostline audit replays proof-of-fix over your closed work items: for every
            ticket with a before and an after photo it checks
          </p>
          <ol className="explain-steps">
            <li>
              <strong>Forensics</strong>: reused or duplicate photos, capture times before the ticket existed, GPS drift.
            </li>
            <li>
              <strong>Same place?</strong> Does the after photo show the same asset as the before photo?
            </li>
            <li>
              <strong>Really fixed?</strong> Claude finds the defect, crops both photos to it and compares them up close.
            </li>
            <li>
              <strong>Came back?</strong> New tickets whose before photo matches an older “fixed” photo.
            </li>
          </ol>
          <p>You get one number: the share of Done tickets that still show the problem. Pick a window and run it; nothing in Jira is changed.</p>
        </EmptyState>
      </>
    );
  }

  const progress = runProgress(run);
  const counts = headline.counts;
  const visibleRows = filtered.slice(0, page * PAGE);

  return (
    <>
      {controls}
      <ErrorBanner error={error} onRetry={() => load()} />

      {active && (
        <section className="card run-status" aria-live="polite">
          <div className="run-status__top">
            <strong>{run.state === 'queued' ? 'Queued: finding closed work items…' : `Auditing ${projectKey}…`}</strong>
            <span className="muted small">
              {run.processed ?? 0} of {run.eligible || run.total || '?'} checked
              {run.total ? ` · ${run.total} closed in the last ${run.days} days` : ''}
            </span>
          </div>
          <ProgressBar value={progress} indeterminate={run.state === 'queued' || !(run.eligible || run.total)} label="Audit progress" />
          <p className="muted small">Results below fill in as batches finish. You can leave this page; the audit keeps running.</p>
        </section>
      )}

      {run.state === 'error' && (
        <div className="banner banner--error" role="alert">
          <strong>The last audit stopped early.</strong> {run.error || 'Partial results are shown below.'} Run it again to finish.
        </div>
      )}

      <section className="hero card">
        <div className="hero__main">
          <span className="eyebrow">
            {projectKey} · last {run.days} days {active ? '· live' : ''}
          </span>
          {headline.audited > 0 ? (
            <>
              <div className="hero__number" data-ghost={formatPct(headline.stillBroken)}>
                {formatPct(headline.stillBroken)}
              </div>
              <p className="hero__line">
                of audited <strong>Done</strong> tickets still show the problem
              </p>
              {headline.upTo > headline.stillBroken && (
                <p className="hero__sub">
                  up to <strong>{formatPct(headline.upTo)}</strong> including the {counts.uncertain} the model wasn’t sure about
                  {counts.uncertain > 0 && (
                    <>
                      {' '}
                      ·{' '}
                      <button type="button" className="btn btn--link" onClick={onOpenReview}>
                        review them
                      </button>
                    </>
                  )}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="hero__number hero__number--pending">{active ? '…' : '0'}</div>
              <p className="hero__line">{active ? 'Waiting for the first verdicts' : 'No closed work item in this window had a usable before + after photo pair.'}</p>
            </>
          )}
        </div>
        <div className="hero__bar" aria-hidden={headline.audited === 0}>
          <VerdictSplit counts={counts} />
        </div>
      </section>

      <section className="stats">
        <Stat label="Audited" value={headline.audited} hint={`${counts.skipped || 0} skipped (no photo pair)`} />
        <Stat label="Verified fixed" value={counts.pass} tone="success" onClick={() => setFilter('pass')} />
        <Stat label="Still broken" value={counts.fail} tone="danger" onClick={() => setFilter('fail')} />
        <Stat label="Needs review" value={counts.uncertain} tone="warning" onClick={() => setFilter('uncertain')} />
        <Stat label="Reused photos" value={headline.reusedPhotos} tone="discovery" hint="recycled as proof of fix" onClick={() => setFilter('reused')} />
        <Stat label="Came back" value={headline.recurrences} tone="discovery" hint="recurrences" onClick={() => setFilter('recurring')} />
      </section>

      <div className="split">
        <section className="card">
          <header className="card__head">
            <h2>Real fix rate by assignee</h2>
            <span className="muted small">verified fixed ÷ audited, worst first{assignee ? ' · click again to clear' : ' · click to filter'}</span>
          </header>
          <AssigneeChart rows={assignees} selected={assignee} onSelect={setAssignee} />
        </section>
        <div className="stack">
          <section className="card">
            <header className="card__head">
              <h2>Came back</h2>
              <span className="muted small">recurrence chains, oldest → newest</span>
            </header>
            <RecurrenceChains chains={chains} itemsByKey={itemsByKey} onOpen={revealItem} />
          </section>
          <section className="card">
            <header className="card__head">
              <h2>Reused photos</h2>
              <span className="muted small">one image used as proof on several tickets</span>
            </header>
            <ReusedClusters clusters={clusters} itemsByKey={itemsByKey} onOpen={revealItem} />
          </section>
        </div>
      </div>

      <section className="card">
        <header className="card__head card__head--wrap">
          <h2>Audited work items</h2>
          <div className="table-tools">
            <div className="chips" role="tablist" aria-label="Filter by verdict">
              {FILTERS.filter((f) => f.id === 'all' || filterCounts[f.id] > 0 || filter === f.id).map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`chip ${filter === f.id ? 'is-on' : ''}`} onClick={() => setFilter(f.id)}>
                  {f.label} <span className="chip__n">{filterCounts[f.id]}</span>
                </button>
              ))}
            </div>
            <input className="search" type="search" placeholder="Search key, summary, assignee" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search audited items" />
          </div>
          {assignee && (
            <div className="active-filter">
              Assignee: <strong>{assignee}</strong>
              <button type="button" className="btn btn--link" onClick={() => setAssignee(null)}>
                clear
              </button>
            </div>
          )}
        </header>
        {filtered.length === 0 ? (
          <p className="muted pad">{items.length ? 'No items match these filters.' : active ? 'Verdicts will appear here as the audit runs.' : 'No items in this audit.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Summary</th>
                  <th>Assignee</th>
                  <th>Verdict</th>
                  <th>Confidence</th>
                  <th>Top reason</th>
                  <th>Flags</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((it) => (
                  <React.Fragment key={it.issueKey}>
                  <tr
                    className={`row row--${it.verdict} ${openKey === it.issueKey ? 'is-open' : ''}`}
                    onClick={() => toggleRow(it.issueKey)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return; // let the key link handle its own Enter
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleRow(it.issueKey);
                      }
                    }}
                    tabIndex={0}
                    aria-expanded={openKey === it.issueKey}
                    aria-label={`${it.issueKey}: ${VERDICT_META[it.verdict].label}. Show evidence`}
                  >
                    <td className="nowrap">
                      <IssueKey issueKey={it.issueKey} />
                    </td>
                    <td className="cell-summary">{it.summary}</td>
                    <td className="nowrap">{it.assignee}</td>
                    <td>
                      <VerdictPill verdict={it.verdict} override={it.override} size="sm" />
                    </td>
                    <td>
                      <ConfidenceMeter value={it.confidence} />
                    </td>
                    <td className="cell-reason" title={it.topReason}>
                      {it.topReason ? <div className="clamp-2">{it.topReason}</div> : <span className="muted">–</span>}
                    </td>
                    <td>
                      <div className="flags">
                        {it.recurrenceOf.length > 0 && <span className="flag flag--recur">Came back</span>}
                        {it.flags.map((f, i) => (
                          <FlagChip key={`${f.code}-${i}`} flag={f} />
                        ))}
                      </div>
                    </td>
                  </tr>
                  {openKey === it.issueKey && (
                    <tr className="row-detail">
                      <td colSpan={7}>
                        <ItemDetail item={it} onClose={closeDetail} scrollOnOpen={scrollToOpen} />
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
            {filtered.length > visibleRows.length && (
              <div className="table-more">
                <button type="button" className="btn btn--subtle" onClick={() => setPage((p) => p + 1)}>
                  Show more ({filtered.length - visibleRows.length} remaining)
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}

function Stat({ label, value, tone = 'neutral', hint, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag type={onClick ? 'button' : undefined} className={`stat stat--${tone} ${onClick ? 'stat--action' : ''}`} onClick={onClick}>
      <span className="stat__value">{value ?? 0}</span>
      <span className="stat__label">{label}</span>
      {hint && <span className="stat__hint">{hint}</span>}
    </Tag>
  );
}

/** 100% stacked strip of verdict shares under the hero number. */
function VerdictSplit({ counts }) {
  const total = counts.pass + counts.fail + counts.uncertain;
  if (!total) return <div className="vsplit vsplit--empty" />;
  const parts = [
    ['fail', counts.fail],
    ['uncertain', counts.uncertain],
    ['pass', counts.pass],
  ];
  return (
    <div>
      <div className="vsplit">
        {parts.map(([k, n]) =>
          n > 0 ? <span key={k} className={`vsplit__part vsplit__part--${VERDICT_META[k].tone}`} style={{ flexGrow: n }} title={`${VERDICT_META[k].label}: ${n}`} /> : null,
        )}
      </div>
      <div className="vsplit__legend">
        {parts.map(([k, n]) => (
          <span key={k}>
            <i className={`sw sw--${VERDICT_META[k].tone}`} /> {VERDICT_META[k].label} <strong>{n}</strong> <span className="muted">({formatPct((n / total) * 100)})</span>
          </span>
        ))}
      </div>
    </div>
  );
}
