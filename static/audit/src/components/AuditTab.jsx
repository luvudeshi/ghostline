import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import {
  DEFAULT_WINDOW,
  POLL_MS,
  RUN_STALL_MS,
  WINDOWS,
  assigneeBreakdown,
  buildRecurrenceChains,
  computeHeadline,
  filterItems,
  isRunActive,
  isRunStalled,
  normalizeClusters,
  normalizeItem,
  reportAfterStart,
  runProgress,
  sortItems,
} from '../lib/report.js';
import { dimLabelPlace } from '../lib/dimLabel.js';
import { IMPACT_METHOD, estimateRepeatVisits, repeatVisitsCopy } from '../lib/impact.js';
import { AssigneeChart, Ruler } from './AssigneeChart.jsx';
import { ItemDetail } from './ItemDetail.jsx';
import { RecurrenceChains, ReusedClusters } from './Insights.jsx';
import { PublishReportButton } from './PublishReportButton.jsx';
import { FindingWall, GhostWall } from './Wall.jsx';
import { Thumb } from './ImagePair.jsx';
import { Marks } from './Marks.jsx';
import { ConfidenceMeter, EmptyState, ErrorBanner, FlagChip, LoadingBlock, ProgressBar, VerdictPill, useNow } from './ui.jsx';
import { LoopIcon, SearchIcon, StackIcon, VerdictGlyph } from './Icons.jsx';
import { agoWords, pct, periodButton, periodWords, plural, share } from './copy.js';

/** Poll interval once a run looks stalled (it may still recover). */
const STALLED_POLL_MS = 30000;
const RUN_STALL_MINUTES = RUN_STALL_MS / 60000;

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'fail', label: 'Not fixed', glyph: 'fail' },
  { id: 'uncertain', label: 'Needs review', glyph: 'uncertain' },
  { id: 'pass', label: 'Verified', glyph: 'pass' },
  { id: 'flagged', label: 'Photo check problems' },
  { id: 'reused', label: 'Reused photo' },
  { id: 'recurring', label: 'Came back' },
  { id: 'skipped', label: 'Not checked', glyph: 'skipped' },
];

const PAGE = 25;
/** Runs whose wall has already been redlined in this session: the draw-in plays once per finished audit. */
const drawnRuns = new Set();

/**
 * The verdict filter and the "Closed by" person are owned by the page (App.jsx) so they travel in the route:
 * `filter` / `onFilterChange`, `assignee` / `onAssigneeChange`. `revealList` changes when a deep link asks to show
 * the filtered list: the page scrolls to it once the report is in. `linkDays` is the period the link came from:
 * it is preselected instead of the last run's.
 */
export function AuditTab({ projectKey, projectName, toast, onOpenReview, filter = 'all', onFilterChange, assignee = null, onAssigneeChange, revealList = 0, linkDays = null, reloadToken = 0, onRunFinished }) {
  const [report, setReport] = useState(null); // { run, items, summary }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [days, setDays] = useState(DEFAULT_WINDOW);
  const [starting, setStarting] = useState(false);
  const setFilter = useCallback((f) => onFilterChange?.(f), [onFilterChange]);
  const [query, setQuery] = useState('');
  const setAssignee = useCallback((a) => onAssigneeChange?.(a), [onAssigneeChange]);
  const [openKey, setOpenKey] = useState(null);
  const [openWhere, setOpenWhere] = useState('list'); // 'wall' | 'list'
  const [scrollToOpen, setScrollToOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pollRef = useRef(null);
  const reqRef = useRef(0);
  const listRef = useRef(null);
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
    setQuery('');
    setOpenKey(null);
    setPage(1);
    load();
  }, [load]);

  // A review decision changed verdicts: reload the report in place (no remount, so paging, search and the open row stay).
  // Not on mount: the load above is already running, and a quiet load started next to it would supersede it and
  // leave `loading` set (a failed quiet load then shows the spinner forever instead of the error).
  const seenToken = useRef(reloadToken);
  useEffect(() => {
    if (reloadToken === seenToken.current) return;
    seenToken.current = reloadToken;
    load({ quiet: true });
  }, [reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = report?.run || null;
  // When this page last saw the run move (processed count or state). A run that has not moved for
  // RUN_STALL_MS is stalled: the Run button comes back and polling slows down instead of spinning forever.
  const progressSeen = useRef({ id: null, sig: null, at: 0 });
  const progressSig = run ? `${run.state}:${run.processed ?? 0}:${run.eligible ?? 0}` : null;
  if (run && (progressSeen.current.id !== run.id || progressSeen.current.sig !== progressSig)) {
    // First sight of a run counts from its start time; later changes count from now.
    progressSeen.current = { id: run.id, sig: progressSig, at: progressSeen.current.id === run.id ? Date.now() : 0 };
  }
  const stalled = isRunStalled(run, progressSeen.current.at, now);
  const active = isRunActive(run) && !stalled;

  // Poll every 3s while the run is queued/running (every 30s once it looks stalled, in case it recovers).
  const polling = isRunActive(run);
  useEffect(() => {
    if (!polling) return undefined;
    let cancelled = false;
    const tick = async () => {
      await load({ quiet: true });
      if (!cancelled) pollRef.current = setTimeout(tick, stalled ? STALLED_POLL_MS : POLL_MS);
    };
    pollRef.current = setTimeout(tick, stalled ? STALLED_POLL_MS : POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(pollRef.current);
    };
  }, [polling, stalled, load]);

  // Toast when a run we were watching completes.
  const prevState = useRef(run?.state);
  useEffect(() => {
    const prev = prevState.current;
    prevState.current = run?.state;
    if ((prev === 'running' || prev === 'queued') && run?.state === 'done') toast?.('success', `Audit finished. ${projectKey} is checked.`);
    if ((prev === 'running' || prev === 'queued') && run?.state === 'error') toast?.('error', `The audit of ${projectKey} stopped early. Run it again to finish.`);
  }, [run?.state, projectKey, toast]);

  // The recurrence sweep runs right after a run is marked done, so its "Came back" links land after
  // polling stops: reload quietly twice more once a watched run finishes.
  const [watchedDone, setWatchedDone] = useState(null);
  const wasActive = useRef(false);
  useEffect(() => {
    if (polling) wasActive.current = true;
    else if (wasActive.current && run?.state === 'done') {
      wasActive.current = false;
      setWatchedDone(run.id);
    }
  }, [polling, run?.state, run?.id]);
  useEffect(() => {
    if (!watchedDone) return undefined;
    const timers = [6000, 20000].map((ms) => setTimeout(() => load({ quiet: true }), ms));
    return () => timers.forEach(clearTimeout);
  }, [watchedDone, load]);
  // The run marked items Needs review: let the review queue (and its tab count) catch up.
  useEffect(() => {
    if (watchedDone) onRunFinished?.();
  }, [watchedDone]); // eslint-disable-line react-hooks/exhaustive-deps

  // The link's period holds over the first finished run shown; a run in progress shows its own.
  const keepLinkDays = useRef(false);
  useEffect(() => {
    keepLinkDays.current = Boolean(linkDays);
    if (linkDays) setDays(linkDays);
  }, [linkDays]);
  useEffect(() => {
    if (!run?.days || !WINDOWS.includes(Number(run.days))) return;
    const keep = keepLinkDays.current && !isRunActive(run);
    keepLinkDays.current = false;
    if (!keep) setDays(Number(run.days));
  }, [run?.id, run?.days]); // eslint-disable-line react-hooks/exhaustive-deps

  const startRun = async () => {
    setStarting(true);
    try {
      const res = await api.startAudit(projectKey, days);
      const newRun = res?.run || res;
      // The backend answers with the run that is still active instead of starting a second one. When that
      // is the run on screen its results stay, and the toast says so (and names the period really running).
      const same = Boolean(newRun?.id) && newRun.id === run?.id;
      setReport((shown) => reportAfterStart(shown, newRun));
      setError(null);
      toast?.('info', same ? `The audit of ${projectKey} is still running, so a new one wasn't started.` : `Running audit of ${projectKey} for ${periodWords(newRun?.days ?? days)}.`);
    } catch (e) {
      toast?.('error', e.message);
    } finally {
      setStarting(false);
    }
  };

  const items = useMemo(() => sortItems((report?.items || []).map(normalizeItem)), [report?.items]);
  const itemsByKey = useMemo(() => new Map(items.map((it) => [it.issueKey, it])), [items]);
  // "Came back" links to work items outside the audit (open ones the sweep found) carry a stub to draw.
  const stubsByKey = useMemo(() => {
    const m = new Map();
    for (const r of report?.summary?.recurrences || []) {
      if (r?.issue?.issueKey) m.set(r.issue.issueKey, r.issue);
      if (r?.ofIssue?.issueKey) m.set(r.ofIssue.issueKey, r.ofIssue);
    }
    return m;
  }, [report?.summary?.recurrences]);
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
  const findings = useMemo(() => items.filter((it) => it.verdict === 'fail'), [items]);

  // A deep link to a person or a verdict (dashboard gadget): bring the filtered list into view once it exists.
  const revealed = useRef(0);
  useEffect(() => {
    if (!revealList || revealed.current === revealList || !items.length || !listRef.current?.scrollIntoView) return;
    revealed.current = revealList;
    try {
      listRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      /* older engines */
    }
  }, [revealList, items.length]);

  // The wall redlines itself once, on the first render of a finished audit. A run watched live has already shown its
  // tiles lit, so it does not replay when it finishes (that blink was right on the verifying-to-verdict moment).
  if (run?.id && active) drawnRuns.add(run.id);
  // The progress line of a run watched live stays (as "Checked all N", or "Checked N of M" when some could not be checked) when it finishes, so the headline and the
  // wall don't jump up the page at the moment the verdict lands.
  const watchedRef = useRef(null);
  if (run?.id && active) watchedRef.current = run.id;
  // A stalled or stopped run keeps its "Checked N of M" line, so its partial results don't read as a finished audit.
  const partial = stalled || run?.state === 'error';
  const showProgress =
    active || (partial && (Number(run?.eligible) || Number(run?.total)) > 0) || (run?.state === 'done' && watchedRef.current === run.id);
  const drawRef = useRef({ id: null, draw: false });
  if (run?.id && run.id !== drawRef.current.id && run.state === 'done') {
    drawRef.current = { id: run.id, draw: !drawnRuns.has(run.id) };
    drawnRuns.add(run.id);
  }

  const pendingPage = useRef(null);
  useEffect(() => {
    setPage(pendingPage.current || 1);
    pendingPage.current = null;
  }, [filter, query, assignee]);

  const closeDetail = useCallback(() => setOpenKey(null), []);
  const toggleRow = (key) => {
    setScrollToOpen(false);
    setOpenWhere('list');
    setOpenKey((cur) => (cur === key && openWhere === 'list' ? null : key));
  };
  const openFromWall = (it) => {
    setScrollToOpen(true);
    setOpenWhere('wall');
    setOpenKey((cur) => (cur === it.issueKey && openWhere === 'wall' ? null : it.issueKey));
  };
  // From the chains / clusters: clear filters, page to the row, expand it and scroll to it.
  const revealItem = (it) => {
    setFilter('all');
    setQuery('');
    setAssignee(null);
    const idx = items.findIndex((x) => x.issueKey === it.issueKey);
    const target = Math.max(1, Math.ceil((idx + 1) / PAGE));
    pendingPage.current = target;
    setPage(target);
    setScrollToOpen(true);
    setOpenWhere('list');
    setOpenKey(it.issueKey);
  };
  const pickAssignee = (name) => {
    setAssignee(name);
    if (name && listRef.current?.scrollIntoView) {
      try {
        listRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch {
        /* older engines */
      }
    }
  };

  if (!projectKey) {
    return (
      <EmptyState title="Pick a project to audit">
        <p>Select a Jira project above. Ghostline checks its work items closed as Done that have a before and an after photo.</p>
      </EmptyState>
    );
  }

  const controls = (
    <div className="runbar">
      <div className="runbar__field">
        <span className="runbar__label" id="period-label">
          Period
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="period-label">
          {WINDOWS.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} className="segmented__btn" onClick={() => setDays(d)} disabled={active}>
              {periodButton(d)}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="btn btn--primary" onClick={startRun} disabled={starting || active}>
        {active ? 'Running audit' : starting ? 'Starting audit' : 'Run audit'}
      </button>
      {run && !active && <PublishReportButton projectKey={projectKey} toast={toast} />}
      {/* Also shown during a run, so on a phone the line it wraps to is already there when the run ends. */}
      {run && (
        <span className="runbar__meta">
          {active ? 'Started' : 'Last run'} {agoWords(active ? run.startedAt : run.finishedAt || run.startedAt, now)}, covering {periodWords(run.days)}.
        </span>
      )}
    </div>
  );

  if (loading && !report) {
    return (
      <>
        {controls}
        <LoadingBlock label={`Loading the latest audit for ${projectKey}`} />
      </>
    );
  }

  if (error && !report) {
    return (
      <>
        {controls}
        <ErrorBanner error={error} onRetry={() => load()} what="The audit" />
      </>
    );
  }

  if (!run) {
    return (
      <>
        {controls}
        <section className="intro">
          <h2 className="display">No audit for {projectName ? `${projectName}` : projectKey} yet.</h2>
          <p className="lede">
            An audit checks every work item closed as Done in the period that has a before and an after photo. Work items that still show the problem
            appear here as a wall of photos. Nothing in Jira changes.
          </p>
          <GhostWall count={8} />
          <dl className="punch punch--intro">
            <div className="punch__row">
              <dt>
                <VerdictGlyph verdict="pending" /> Photo checks
              </dt>
              <dd>Is the after photo reused from another work item, taken before the report, or taken somewhere else?</dd>
            </div>
            <div className="punch__row">
              <dt>
                <VerdictGlyph verdict="pending" /> Same place?
              </dt>
              <dd>Does the after photo show the same spot as the before photo?</dd>
            </div>
            <div className="punch__row">
              <dt>
                <VerdictGlyph verdict="pending" /> Fixed?
              </dt>
              <dd>Ghostline finds the reported problem in both photos and compares close-ups of that area.</dd>
            </div>
            <div className="punch__row">
              <dt>
                <VerdictGlyph verdict="pending" /> Came back?
              </dt>
              <dd>Does a newer before photo match an older after photo that was called fixed?</dd>
            </div>
          </dl>
        </section>
      </>
    );
  }

  const progress = runProgress(run);
  const counts = headline.counts;
  const visibleRows = filtered.slice(0, page * PAGE);
  const audited = headline.audited;
  const denom = Number(run.eligible) || Number(run.total) || 0;
  // The run was capped at the admin's "most work items per audit" (src/jobs/audit.js records truncatedFrom).
  const capped = Number(run.truncatedFrom) > Number(run.eligible) && Number(run.eligible) > 0;
  const wallDetail = openKey && openWhere === 'wall' ? itemsByKey.get(openKey) : null;

  let sentence;
  if (audited > 0 && (active || partial)) sentence = `So far, ${counts.fail} of ${audited} checked work items still show the problem.`;
  else if (audited > 0 && counts.fail > 0) sentence = `${counts.fail} of ${audited} work items closed as Done still show the problem.`;
  else if (audited > 0 && counts.uncertain === 0)
    sentence = audited === 1 ? 'The checked work item shows the fix.' : `All ${audited} checked work items show the fix.`;
  else if (audited > 0) sentence = `No checked work item still shows the problem.`;
  else if (active) sentence = `Checking work items closed as Done in ${periodWords(run.days)}.`;
  // A stalled or stopped run with nothing checked yet: not the finished "None ... have both photos" (eligible ones do).
  else if (partial && denom > 0)
    sentence =
      counts.skipped > 0
        ? `So far, ${plural(counts.skipped, 'work item')} could not be checked.`
        : `So far, none of the ${plural(denom, 'work item')} with both photos has been checked.`;
  else if (Number(run.eligible) > 0 && counts.skipped > 0)
    sentence = `None of the ${plural(counts.skipped, 'work item')} with both photos could be checked.`;
  else sentence = `None of the ${plural(run.total || 0, 'work item')} closed as Done in ${periodWords(run.days)} have both photos.`;

  return (
    <>
      {controls}
      <ErrorBanner error={error} onRetry={() => load()} what="The audit" />

      {stalled && (
        <div className="banner banner--error" role="status">
          <VerdictGlyph verdict="uncertain" />
          <span className="banner__text">
            This audit appears stalled: nothing has moved for over {Math.round(RUN_STALL_MINUTES)} minutes. Partial results are shown below. Run the
            audit again to finish it.
          </span>
        </div>
      )}

      {run.state === 'error' && (
        <div className="banner banner--error" role="alert">
          <VerdictGlyph verdict="fail" />
          <span className="banner__text">
            The last audit stopped early. {run.error || 'Partial results are shown below.'} Run the audit again to finish.
          </span>
        </div>
      )}

      <section className="headline" aria-labelledby="audit-headline">
        {showProgress && (
          <div className="headline__progress">
            <p className="headline__progress-text">
              <VerdictGlyph verdict={active ? 'pending' : partial || counts.skipped > 0 ? 'uncertain' : 'pass'} />
              {!active
                ? partial
                  ? `Checked ${run.processed ?? audited} of ${denom} work items`
                  : counts.skipped > 0
                    ? `Checked ${audited} of ${denom || run.processed || 0} work items`
                    : `Checked all ${denom || run.processed || 0} work items`
                : run.state === 'queued' || !denom
                  ? 'Finding work items closed as Done'
                  : `Checked ${run.processed ?? 0} of ${denom} work items`}
            </p>
            <ProgressBar value={active || partial ? progress : 100} indeterminate={active && (run.state === 'queued' || !denom)} label="Audit progress" />
          </div>
        )}
        <div className={`headline__grid ${audited > 0 ? 'headline__grid--pair' : ''}`}>
          <h2 className="display headline__title" id="audit-headline">
            {emphasizeCount(sentence)}
          </h2>
          {audited > 0 ? (
            <>
              <p className="lede headline__lede">
                Jira counts {audited === 1 ? 'it' : `all ${audited}`} as resolved. Photos confirm {counts.pass}
                {audited >= 20 ? ` (${pct(counts.pass, audited)})` : ''}.
                {counts.uncertain > 0 && (
                  <>
                    {' '}
                    {counts.uncertain === 1 ? '1 more needs a reviewer.' : `${counts.uncertain} more need a reviewer.`}{' '}
                    <button type="button" className="link-btn" onClick={onOpenReview}>
                      Open review queue
                    </button>
                  </>
                )}
                {counts.skipped > 0 && ` ${counts.skipped} could not be checked; the reasons are in the table.`}
              </p>
              {/* While a run is watched its estimate's room is held (not shown), so the page doesn't move when it lands. */}
              {active ? <RepeatVisits stillBroken={Math.max(1, counts.fail)} reserve /> : <RepeatVisits stillBroken={counts.fail} />}
              <ReportedVsVerified counts={counts} audited={audited} />
              <StatTiles counts={counts} audited={audited} />
            </>
          ) : (
            !active &&
            (Number(run.eligible) > 0 && counts.skipped > 0 ? (
              <p className="lede headline__lede">Verification did not complete for these work items. The reason for each is in the table below; run the audit again to retry them.</p>
            ) : (
              <p className="lede headline__lede">Ghostline can only check work items with a before and an after photo. Attach both and run the audit again.</p>
            ))
          )}
        </div>
        {capped && (
          <p className="caption headline__scope" data-gl-numeric>
            Audited the {run.eligible} most recent of {run.truncatedFrom} Done work items with both photos.
          </p>
        )}
      </section>

      {(findings.length > 0 || active) && (
        <section className="wall-section" aria-label="Not fixed">
          {findings.length > 0 && (
            <FindingWall items={findings} openKey={openWhere === 'wall' ? openKey : null} onOpen={openFromWall} draw={drawRef.current.draw && !active} />
          )}
          {active && findings.length === 0 && <GhostWall count={8} />}
          {active && <p className="caption">Work items that still show the problem appear here as they are checked.</p>}
          {wallDetail && <ItemDetail key={wallDetail.issueKey} item={wallDetail} onClose={closeDetail} scrollOnOpen={scrollToOpen} />}
        </section>
      )}

      {audited > 0 && (
        <div className="insights">
          <section className="block block--gap">
            <header className="block__head">
              <h2>Where the gap is</h2>
              <p className="block__sub">Share of each person's Done work items that the photos verify. Select a row to list their work items.</p>
            </header>
            <AssigneeChart rows={assignees} selected={assignee} onSelect={pickAssignee} />
          </section>
          <div className="insights__side">
            <section className="block block--came-back">
              <header className="block__head">
                <h2>
                  <LoopIcon /> Came back
                </h2>
              </header>
              <RecurrenceChains chains={chains} itemsByKey={itemsByKey} stubsByKey={stubsByKey} onOpen={revealItem} />
            </section>
            <section className="block block--reused">
              <header className="block__head">
                <h2>
                  <StackIcon /> Reused photos
                </h2>
              </header>
              <ReusedClusters clusters={clusters} itemsByKey={itemsByKey} onOpen={revealItem} />
            </section>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <section className="block list-block" ref={listRef} aria-labelledby="list-title">
          <header className="block__head block__head--tools">
            <h2 id="list-title">Every checked work item</h2>
            <label className="search">
              <SearchIcon />
              <span className="gl-visually-hidden">Search work items</span>
              <input type="search" placeholder="Search key, summary or person" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </header>
          <div className="filters" role="group" aria-label="Show work items">
            {FILTERS.filter((f) => f.id === 'all' || filterCounts[f.id] > 0 || filter === f.id).map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} className={`filter filter--${f.id}`} onClick={() => setFilter(f.id)}>
                {f.glyph && <VerdictGlyph verdict={f.glyph} size={14} />}
                {f.label}
                <span className="filter__n" data-gl-numeric>
                  {filterCounts[f.id]}
                </span>
              </button>
            ))}
            {assignee && (
              <button type="button" className="filter filter--person" aria-pressed="true" onClick={() => setAssignee(null)} aria-label={`Closed by ${assignee}. Show everyone`}>
                Closed by {assignee}
                <span aria-hidden="true" className="filter__x">
                  Show everyone
                </span>
              </button>
            )}
          </div>

          {filtered.length === 0 ? (
            <p className="muted pad">No work items match. Clear the search or pick another filter.</p>
          ) : (
            <div className="table-wrap">
              <table className="worklist">
                <thead>
                  <tr>
                    <th className="col-photo">
                      <span className="gl-visually-hidden">After photo</span>
                    </th>
                    <th>Work item</th>
                    <th className="col-who">Closed by</th>
                    <th className="col-verdict">Verdict</th>
                    <th className="col-cert">Certainty</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((it) => {
                    const isOpen = openKey === it.issueKey && openWhere === 'list';
                    return (
                      <React.Fragment key={it.issueKey}>
                        <tr
                          className={`worklist__row worklist__row--${it.verdict} ${isOpen ? 'is-open' : ''}`}
                          onClick={() => toggleRow(it.issueKey)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleRow(it.issueKey);
                            }
                          }}
                          tabIndex={0}
                          // No aria-expanded: a table row only supports it inside a treegrid. The label carries the Show/Hide state.
                          aria-label={`${it.issueKey}, ${it.summary}. ${VERDICT_A11Y[it.verdict]}. ${isOpen ? 'Hide' : 'Show'} evidence`}
                        >
                          <td className="col-photo">
                            {it.afterId ? (
                              <Thumb attachmentId={it.afterId} alt="" className={`thumb--${it.verdict}`}>
                                {(it.verdict === 'fail' || it.verdict === 'uncertain') && (
                                  // Brackets for both: a cloud at thumbnail size covers the photo it is about.
                                  <Marks kind="brackets" tone={it.verdict} inset={THUMB_INSET} />
                                )}
                              </Thumb>
                            ) : (
                              <span className="thumb thumb--empty" />
                            )}
                          </td>
                          <td className="col-item">
                            <span className="worklist__key">{it.issueKey}</span>
                            <span className="worklist__summary">{it.summary}</span>
                            {it.topReason && <span className="worklist__reason">{it.topReason}</span>}
                          </td>
                          <td className="col-who">{it.assignee}</td>
                          <td className="col-verdict">
                            <VerdictPill verdict={it.verdict} override={it.override} size="sm" />
                            {(it.flags.length > 0 || it.recurrenceOf.length > 0) && (
                              <RowChips item={it} />
                            )}
                          </td>
                          <td className="col-cert">{it.verdict === 'skipped' ? <span className="muted">Not rated</span> : <ConfidenceMeter value={it.confidence} />}</td>
                        </tr>
                        {isOpen && (
                          <tr className="worklist__detail">
                            <td colSpan={5}>
                              <ItemDetail item={it} onClose={closeDetail} scrollOnOpen={scrollToOpen} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
              {filtered.length > visibleRows.length && (
                <div className="table-more">
                  <button type="button" className="btn btn--subtle" onClick={() => setPage((p) => p + 1)}>
                    Show {Math.min(PAGE, filtered.length - visibleRows.length)} more
                  </button>
                  <span className="muted small">
                    {visibleRows.length} of {filtered.length} shown
                  </span>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}

const VERDICT_A11Y = { pass: 'Verified', fail: 'Not fixed', uncertain: 'Needs review', skipped: 'Not checked' };
/** Table thumbnails frame the photo itself at thumbnail scale: thin strokes, short arms, no tags. */
const THUMB_INSET = { t: 0.16, r: 0.16, b: 0.16, l: 0.16 };
const MAX_CHIPS = 2;

/** Flag chips on a table row: at most two, then "+1 more" as text (Blueline v2 3.3). Every chip keeps its title. */
function RowChips({ item }) {
  const chips = [
    ...(item.recurrenceOf.length > 0
      ? [
          <span key="came-back" className="check-tag check-tag--came-back">
            <LoopIcon size={12} />
            Came back
          </span>,
        ]
      : []),
    ...item.flags.map((f, i) => <FlagChip key={`${f.code}-${i}`} flag={f} />),
  ];
  const more = chips.length - MAX_CHIPS;
  return (
    <span className="worklist__tags">
      {chips.slice(0, MAX_CHIPS)}
      {more > 0 && <span className="worklist__more">+{more} more</span>}
    </span>
  );
}

/**
 * The business case in one quiet line under the headline (#77): still-broken work items (Not fixed and Rejected,
 * never Needs review) times the sourced visits-per-missed-fix benchmark. Always "estimated", always with the
 * multiplication and the source on screen; the disclosure says where the number comes from. Hidden at 0.
 */
function RepeatVisits({ stillBroken, reserve = false }) {
  const copy = repeatVisitsCopy(estimateRepeatVisits({ stillBroken }));
  if (!copy) return null;
  return (
    <div className={`headline__impact impact${reserve ? ' is-reserved' : ''}`} aria-hidden={reserve || undefined} inert={reserve || undefined}>
      <p className="impact__line" data-gl-numeric>
        <span className="impact__lead">{copy.lead}</span>: {copy.math}
      </p>
      <details className="impact__how">
        <summary>How is this estimated?</summary>
        <p className="impact__method">{IMPACT_METHOD.join(' ')}</p>
      </details>
    </div>
  );
}

/**
 * Reported vs verified, as paired bars on a ruler (Blueline v2 2.4, 2.5). Reported is solid graphite: every checked
 * work item was closed as Done. Verified runs Verified, Needs review, Not fixed, so the gap sits at the right
 * end, and a drafted dimension line under it measures the gap from the verified end to the reported end.
 * Values sit at the bar ends. The dimension drawing is aria-hidden; the figure's label carries the numbers.
 */
/** Presentational: the headline's first count picked out in the accent color. Text content is unchanged. */
function emphasizeCount(sentence) {
  const m = /\d+/.exec(sentence);
  if (!m) return sentence;
  return (
    <>
      {sentence.slice(0, m.index)}
      <span className="headline__num">{m[0]}</span>
      {sentence.slice(m.index + m[0].length)}
    </>
  );
}

/** Presentational: the headline counts as colored tiles. The sentence and lede carry them for screen readers. */
function StatTiles({ counts, audited }) {
  const tiles = [
    { id: 'fail', n: counts.fail, label: 'Not fixed' },
    { id: 'uncertain', n: counts.uncertain, label: 'Needs review' },
    { id: 'pass', n: counts.pass, label: 'Verified' },
    { id: 'checked', n: audited, label: 'Checked' },
  ];
  return (
    <ul className="stat-tiles headline__tiles" aria-hidden="true">
      {tiles.map((t) => (
        <li key={t.id} className={`stat-tile stat-tile--${t.id}`}>
          <span className="stat-tile__n" data-gl-numeric>
            {t.n}
          </span>
          <span className="stat-tile__label">{t.label}</span>
        </li>
      ))}
    </ul>
  );
}

function ReportedVsVerified({ counts, audited }) {
  const gapPoints = Math.round(((counts.fail + counts.uncertain) / audited) * 100);
  const w = (n) => `${(n / audited) * 100}%`;
  const verifiedAt = (counts.pass / audited) * 100;
  const unverified = counts.fail + counts.uncertain;
  // Percent points when the audit is big enough for percentages, else a count, matching the values. The label names
  // what it counts, so it never reads as a second, disagreeing 'N of M' under the headline's.
  const gapWords = audited >= 20 ? `${100 - Math.round(verifiedAt)} points not verified` : `${unverified} not verified`;
  return (
    <figure className="pair-bars" aria-label={`Marked Done ${share(audited, audited)}. Verified fixed ${share(counts.pass, audited)}. ${gapPoints} percentage points not verified.`}>
      <div className="pair-bars__row">
        <span className="pair-bars__head">
          <span className="pair-bars__label">Marked Done</span>
          <span className="pair-bars__value" data-gl-numeric style={{ '--at': '100%' }}>
            {audited >= 20 ? '100%' : `${audited} of ${audited}`}
          </span>
        </span>
        <span className="pair-bars__track">
          <span className="pair-bars__seg pair-bars__seg--reported" style={{ width: '100%' }} />
        </span>
      </div>
      <div className="pair-bars__row">
        <span className="pair-bars__head">
          <span className="pair-bars__label">Verified fixed</span>
          <span className="pair-bars__value" data-gl-numeric style={{ '--at': `${verifiedAt}%` }}>
            {share(counts.pass, audited)}
          </span>
        </span>
        <span className="pair-bars__track">
          {counts.pass > 0 && <span className="pair-bars__seg pair-bars__seg--verified" style={{ width: w(counts.pass) }} />}
          {counts.uncertain > 0 && <span className="pair-bars__seg pair-bars__seg--review" style={{ width: w(counts.uncertain) }} />}
          {counts.fail > 0 && <span className="pair-bars__seg pair-bars__seg--broken" style={{ width: w(counts.fail) }} />}
        </span>
      </div>
      {unverified > 0 && <DimensionLine from={verifiedAt} label={gapWords} />}
      <Ruler className="pair-bars__ruler" />
    </figure>
  );
}

/**
 * An architectural dimension line from `from`% to the reported end (100%): extension lines rising to both bar
 * ends, 45-degree slash ticks, and the measurement set in a break in the line.
 * Where the measurement goes is measured, not guessed from the percentage (the label, "22 points not verified", is
 * about 125px since #344): in the line while at least 12px of line shows on each side of it; else outside, to the
 * left of the verified end, when it fits there; else hanging under the line, centred on the gap. The label's text
 * width goes to CSS as --lw so the outside positions stay inside the track (the gadget's Dimension does this, #359).
 */
function DimensionLine({ from, label }) {
  const ref = useRef(null);
  const labelRef = useRef(null);
  const [place, setPlace] = useState(100 - from < 45 ? 'left' : 'in');
  const [lw, setLw] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    const lab = labelRef.current;
    if (!el || !lab) return undefined;
    const check = () => {
      // The text width without the padding, which differs between the placements (else the choice could flip-flop).
      const cs = getComputedStyle(lab);
      const w = Math.ceil(lab.offsetWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
      const track = el.getBoundingClientRect().width;
      if (!(track > 0 && w > 0)) return;
      setLw(w);
      setPlace(dimLabelPlace(((100 - from) / 100) * track, (from / 100) * track, w));
    };
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    ro.observe(lab);
    return () => ro.disconnect();
  }, [from, label]);
  return (
    <span
      ref={ref}
      className={`dim${place === 'in' ? '' : ` dim--narrow dim--${place}`}`}
      style={{ '--from': `${from}%`, ...(lw ? { '--lw': `${lw}px` } : null) }}
      aria-hidden="true"
    >
      <span className="dim__ext dim__ext--from" />
      <span className="dim__ext dim__ext--to" />
      <span className="dim__line" />
      <span className="dim__tick dim__tick--from" />
      <span className="dim__tick dim__tick--to" />
      <span ref={labelRef} className="dim__label" data-gl-numeric>
        {label}
      </span>
    </span>
  );
}
