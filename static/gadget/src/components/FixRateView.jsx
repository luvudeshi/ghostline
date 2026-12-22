import React, { useLayoutEffect, useRef, useState } from 'react';
import { pct } from '../api.js';
import { openAudit } from '../nav.js';
import { Brand, GhostMark } from './GhostMark.jsx';
import { Trend } from './Trend.jsx';
import { Offenders } from './Offenders.jsx';
import { Worst } from './Worst.jsx';
import { DraftPair } from './DraftPair.jsx';
import { estimateRepeatVisits, repeatVisitsCopy } from '../lib/impact.js';

/** A date-only label in the user's locale ("Dec 18"); the year only when it is not this year. */
function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleString(undefined, opts);
}

const plural = (n, one, many) => (n === 1 ? one : many);
const clamp01 = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function FixRateView({ data, refreshing, onRefresh }) {
  const { projectKey, days, reported, verified, gapPts, breakdown, trend, offenders, auditRun } = data;
  const hasEvidence = verified.rate != null && verified.judged > 0;
  const broken = breakdown?.broken || 0;
  const review = breakdown?.review || 0;
  // auditRun is the newest run in any state; "last audit" is the newest FINISHED one.
  const runState = auditRun?.state || null;
  const auditBusy = runState === 'queued' || runState === 'running';
  const lastAudit = data.lastCompletedAudit || (runState === 'done' ? auditRun : null);
  const auditDate = lastAudit && fmtDate(lastAudit.finishedAt || lastAudit.startedAt);
  const showTrend = hasEvidence && trend?.length > 1;
  const showOffenders = hasEvidence && offenders?.length > 0;
  const showWorst = hasEvidence && data.worst?.length > 0;
  // #77: the audit headline's estimate, same rule (Not fixed only, never Needs review), as one caption.
  const impact = hasEvidence ? repeatVisitsCopy(estimateRepeatVisits({ stillBroken: broken })) : null;

  return (
    <article className={`fr ${refreshing ? 'is-refreshing' : ''}`} aria-busy={refreshing || undefined}>
      <FrHead projectKey={projectKey} days={days} refreshing={refreshing} onRefresh={onRefresh} />

      <div className="fr__body">
        <section className="fr__lead" aria-label="Closed as Done compared with verified fixed">
          <PairedBars reported={reported} verified={verified} gapPts={gapPts} breakdown={breakdown} hasEvidence={hasEvidence} />
          <FormulaNote reported={reported} days={days} />

          {hasEvidence ? (
            <p className="claim">
              {broken > 0 ? (
                <span className="claim__lead">
                  {broken} work {plural(broken, 'item', 'items')} closed as Done still {plural(broken, 'shows', 'show')} the problem.
                </span>
              ) : review > 0 ? (
                <span className="claim__lead">No checked work item closed as Done still shows the problem.</span>
              ) : (
                <span className="claim__lead">Every checked work item closed as Done shows the fix.</span>
              )}{' '}
              {review > 0 && (
                <>
                  <span className="claim__more">
                    {review} {broken > 0 ? 'more ' : ''}{plural(review, 'needs', 'need')} review.
                  </span>{' '}
                </>
              )}
              <button type="button" className="link" onClick={() => openAudit({ project: projectKey, status: broken > 0 ? 'broken' : undefined })}>
                Open audit
              </button>
            </p>
          ) : (
            <p className={auditBusy ? 'claim claim--running' : 'claim'}>
              {auditBusy ? (
                <>
                  <span className="claim__lead">An audit of {projectKey} is running.</span> Results appear here as work items are
                  checked.
                </>
              ) : runState === 'error' && !lastAudit ? (
                <>
                  <span className="claim__lead">The audit of {projectKey} stopped early.</span> Run it again from the audit page.
                </>
              ) : lastAudit ? (
                <>
                  <span className="claim__lead">No checked work items in the last {days} days.</span> The last audit
                  {auditDate ? ` (${auditDate})` : ''} found no work item closed as Done in this period with a before and an
                  after photo.
                </>
              ) : (
                <>
                  <span className="claim__lead">No audit for {projectKey} yet.</span> An audit checks every work item closed as
                  Done in the period that has a before and an after photo.
                </>
              )}{' '}
              <button type="button" className="link" onClick={() => openAudit({ project: projectKey })}>
                Open audit
              </button>
            </p>
          )}
          {impact && (
            <p className="impact" data-gl-numeric>
              <span className="impact__lead">{impact.lead}</span>: {impact.math}
            </p>
          )}
        </section>

        {/* DOM order is reading and focus order: the plate sits under the claim, then months and people */}
        {showWorst && <Worst items={data.worst} projectKey={projectKey} />}

        {(showTrend || showOffenders) && (
          <div className="fr__side">
            {showTrend && <Trend trend={trend} reportedRate={reported.rate} />}
            {showOffenders && <Offenders offenders={offenders} projectKey={projectKey} />}
          </div>
        )}
      </div>

      <FrFoot>
        {hasEvidence
          ? `${verified.judged} of ${reported.done} Done work items checked${auditDate ? `, last audit ${auditDate}` : ''}${auditBusy ? ', audit running' : ''}`
          : `${reported.done} Done work ${plural(reported.done, 'item', 'items')}, none checked yet`}
      </FrFoot>
    </article>
  );
}

/** The frame's header (BLUELINE_V2 3.1): scope sentence left, refresh right. Shared by the loaded and error views. */
function FrHead({ projectKey, days, refreshing, onRefresh }) {
  return (
    <header className="fr__head">
      <Brand />
      <h2 className="fr__scope">
        {projectKey}, last {days} days
      </h2>
      <button type="button" className="icon-btn" onClick={onRefresh} disabled={refreshing} aria-label="Refresh">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
        </svg>
      </button>
    </header>
  );
}

function FrFoot({ children }) {
  return (
    <footer className="fr__foot">
      <span className="fr__coverage">{children}</span>
      <span className="wordmark">
        <GhostMark size={16} />
        Ghostline
      </span>
    </footer>
  );
}

/**
 * The fix rate didn't load: the same frame as the loading and loaded views (header, ghosted draft pair where the
 * bars go, the note in the claim's place, footer), so nothing jumps. A retry fades it (is-refreshing) in place.
 */
export function FixRateError({ projectKey, days, message, refreshing, onRetry }) {
  return (
    <article className={`fr ${refreshing ? 'is-refreshing' : ''}`} aria-busy={refreshing || undefined}>
      <FrHead projectKey={projectKey} days={days} refreshing={refreshing} onRefresh={onRetry} />
      <div className="fr__body">
        <section className="fr__lead state--error">
          <div className="state__ghost">
            <DraftPair />
          </div>
          <div className="note" role="alert">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="note__glyph">
              <rect x="2.25" y="2.25" width="11.5" height="11.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
            </svg>
            <p>Fix rate didn't load. {message}</p>
            <button type="button" className="btn" onClick={onRetry} disabled={refreshing}>
              Try again
            </button>
          </div>
        </section>
        {/* an empty side column keeps the lead at the loading frame's width */}
        <div className="fr__side" aria-hidden="true" />
      </div>
      <FrFoot />
    </article>
  );
}

/**
 * The signature (BLUELINE_V2 4c): Jira's reported rate as a solid graphite bar and the verified rate on the same
 * ruler. The verified bar runs good to bad (Verified, Needs review, Not fixed) and ends where Jira's does, so the
 * gap sits at its right end. A drafted dimension line under it measures the gap in points.
 * On load the verified fill starts level with the reported bar, then drops to its true length and uncovers the gap
 * ("the drop"); the dimension line draws once it lands. CSS only, so a refresh does not replay it.
 */
function PairedBars({ reported, verified, gapPts, breakdown, hasEvidence }) {
  const r = clamp01(reported.rate);
  const v = hasEvidence ? Math.min(r, clamp01(verified.rate)) : 0;
  const gap = Math.max(0, gapPts ?? 0);
  const review = breakdown?.review || 0;
  const broken = breakdown?.broken || 0;
  // Split the gap between Needs review and Not fixed by their counts (all Not fixed if the split is unknown).
  const span = Math.max(0, r - v);
  const rv = review + broken > 0 ? (span * review) / (review + broken) : 0;
  const showGap = hasEvidence && span > 0;
  return (
    <div
      className={`pair ${hasEvidence ? 'pair--checked' : 'pair--unchecked'}`}
      style={{ '--r': r, '--v': v, '--rv': rv, '--drop': v > 0 ? r / v : 1 }}
    >
      <div className="pair__row pair__row--reported">
        <span className="pair__label">Closed as Done</span>
        <span className="pair__track" role="img" aria-label={`Closed as Done ${pct(reported.rate)}, ${reported.done} of ${reported.active} work items`}>
          <span className="bar bar--reported" />
        </span>
        <span className="pair__value" data-gl-numeric aria-hidden="true">
          {pct(reported.rate)}
        </span>
      </div>
      <div className="pair__row pair__row--verified">
        <span className="pair__label">Verified fixed</span>
        {hasEvidence ? (
          <span
            className="pair__track"
            role="img"
            aria-label={`Verified fixed ${pct(verified.rate)}${gap > 0 ? `, ${gap} percentage ${plural(gap, 'point', 'points')} not verified` : ''}`}
          >
            {showGap && rv > 0 && <span className="bar bar--review" />}
            {showGap && <span className="bar bar--broken" />}
            <span className="bar bar--verified" />
          </span>
        ) : (
          <span className="pair__track" role="img" aria-label="Verified fixed: not checked yet">
            <span className="bar bar--unchecked" />
          </span>
        )}
        {hasEvidence ? (
          <span className="pair__value pair__value--verified" data-gl-numeric aria-hidden="true">
            {pct(verified.rate)}
          </span>
        ) : (
          <span className="pair__value pair__value--none" aria-hidden="true">
            Not checked
          </span>
        )}
      </div>
      {showGap && gap > 0 && <Dimension points={gap} span={span} />}
      <Ruler />
    </div>
  );
}

/**
 * How the two rates are worked out, in one muted line under the pair (src/resolvers/gadget.js aggregateFixRate):
 * Closed as Done is Done over every work item opened or resolved in the period; Verified fixed scales that by the share
 * of photo-checked Done items that passed. Uses the .impact caption style (12px, subtle).
 */
function FormulaNote({ reported, days }) {
  const { done = 0, active = 0 } = reported || {};
  return (
    <p className="impact fr__formula" data-gl-numeric>
      Closed as Done: {done} of {active} work {plural(active, 'item', 'items')} opened or resolved in the last {days} days, the share closed with a Done status. Verified
      fixed: that rate times the share of checked Done work items that passed.
    </p>
  );
}

/**
 * Architectural dimension line (BLUELINE_V2 2.4) from the verified end to the reported end: 1px line, 45-degree
 * slash ticks, extension lines rising to both bar ends, the measurement in a break in the line. When the gap is
 * too narrow to show line on both sides of the label (56px at least) the label moves to the right of the reported end. Decorative: the bar group carries the words.
 * The label's measured width goes to CSS as --lw, so a narrow-gap chip centred under the gap is clamped inside the
 * track at a low or full rate (the lead clips, and the number comes first).
 */
function Dimension({ points, span }) {
  const ref = useRef(null);
  const labelRef = useRef(null);
  const [narrow, setNarrow] = useState(false);
  const [lw, setLw] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    // In the line only while at least 12px of line shows on each side of the label (and never under 56px).
    const check = () => {
      const w = labelRef.current?.offsetWidth || 0;
      setLw(w);
      setNarrow(span * el.getBoundingClientRect().width < Math.max(56, w + 24));
    };
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (labelRef.current) ro.observe(labelRef.current);
    return () => ro.disconnect();
  }, [span, points]);
  return (
    <div ref={ref} className={`dim ${narrow ? 'dim--narrow' : ''}`} style={lw ? { '--lw': `${lw}px` } : undefined} aria-hidden="true">
      <span className="dim__ext dim__ext--from" />
      <span className="dim__ext dim__ext--to" />
      <span className="dim__line" />
      <span className="dim__tick dim__tick--from" />
      <span className="dim__tick dim__tick--to" />
      <span ref={labelRef} className="dim__label" data-gl-numeric>
        {points} {plural(points, 'point', 'points')} not verified
      </span>
    </div>
  );
}

/** The shared ruler (BLUELINE_V2 3.4): minor ticks every 10, major ticks at 0, 50 and 100, labels at those three (the end one "100%", as the audit's). */
function Ruler() {
  return (
    <div className="ruler" aria-hidden="true">
      <span className="ruler__ticks" />
      <span className="ruler__lbl" style={{ left: '0%' }}>
        0
      </span>
      <span className="ruler__lbl ruler__lbl--mid" style={{ left: '50%' }}>
        50
      </span>
      <span className="ruler__lbl ruler__lbl--end" style={{ left: '100%' }}>
        100%
      </span>
    </div>
  );
}
