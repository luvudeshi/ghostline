import React from 'react';
import { pct } from '../api.js';
import { openAudit } from '../nav.js';
import { GhostMark } from './GhostMark.jsx';
import { Trend } from './Trend.jsx';
import { Offenders } from './Offenders.jsx';
import { Worst } from './Worst.jsx';

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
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

  return (
    <article className={`fr ${refreshing ? 'is-refreshing' : ''}`} aria-busy={refreshing || undefined}>
      <header className="fr__head">
        <h2 className="fr__scope">
          {projectKey}, last {days} days
        </h2>
        <button type="button" className="icon-btn" onClick={onRefresh} disabled={refreshing} aria-label="Refresh">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
          </svg>
        </button>
      </header>

      <div className="fr__body">
        <section className="fr__lead" aria-label="Reported fixed compared with verified fixed">
          <PairedBars reported={reported} verified={verified} gapPts={gapPts} hasEvidence={hasEvidence} />

          {hasEvidence ? (
            <p className="claim">
              {broken > 0 ? (
                <span className="claim__lead">
                  {broken} work {plural(broken, 'item', 'items')} closed as Done still {plural(broken, 'shows', 'show')} the problem.
                </span>
              ) : (
                <span className="claim__lead">Every checked work item closed as Done shows the fix.</span>
              )}{' '}
              {review > 0 && `${review} more ${plural(review, 'needs', 'need')} review. `}
              <button type="button" className="link" onClick={() => openAudit({ project: projectKey, status: broken > 0 ? 'broken' : undefined })}>
                Open audit
              </button>
            </p>
          ) : (
            <p className="claim">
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
        </section>

        {(showTrend || showOffenders) && (
          <div className="fr__side">
            {showTrend && <Trend trend={trend} reportedRate={reported.rate} />}
            {showOffenders && <Offenders offenders={offenders} projectKey={projectKey} />}
          </div>
        )}

        {showWorst && <Worst items={data.worst} projectKey={projectKey} />}
      </div>

      <footer className="fr__foot">
        <span className="fr__coverage">
          {hasEvidence
            ? `${verified.judged} of ${reported.done} Done work items checked${auditDate ? `, last audit ${auditDate}` : ''}${auditBusy ? ', audit running' : ''}`
            : `${reported.done} Done work items, none checked yet`}
        </span>
        <span className="wordmark">
          <GhostMark size={16} />
          Ghostline
        </span>
      </footer>
    </article>
  );
}

/**
 * The money shot (DESIGN_SYSTEM 10c): Jira's reported rate as a solid graphite bar and the verified rate on the
 * same ruler. The verified row carries the redline hatch from the verified value up to the reported value, so the
 * gap reads as the part of "Done" that didn't hold up. On load the verified bar starts level with the reported bar,
 * holds, then drops to its true length and uncovers the hatch ("the drop").
 */
function PairedBars({ reported, verified, gapPts, hasEvidence }) {
  const r = clamp01(reported.rate);
  const v = hasEvidence ? clamp01(verified.rate) : 0;
  const gap = Math.max(0, gapPts ?? 0);
  return (
    <div className="pair" style={{ '--r': r, '--v': v, '--drop': v > 0 ? r / v : 1 }}>
      <div className="pair__row">
        <span className="pair__label" id="lbl-reported">
          Reported fixed
        </span>
        <span className="pair__track" role="img" aria-label={`Reported fixed ${pct(reported.rate)}, ${reported.done} of ${reported.active} work items marked Done`}>
          <span className="bar bar--reported" />
        </span>
        <span className="pair__value" data-gl-numeric aria-hidden="true">
          {pct(reported.rate)}
        </span>
      </div>
      <div className="pair__row">
        <span className="pair__label">Verified fixed</span>
        {hasEvidence ? (
          <span
            className="pair__track"
            role="img"
            aria-label={`Verified fixed ${pct(verified.rate)}${gap > 0 ? `, ${gap} percentage points not verified` : ''}`}
          >
            {gap > 0 && <span className="bar bar--gap" />}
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
      <Ruler />
    </div>
  );
}

/** 0 to 100% drafting ruler: minor ticks every 10, labels at 0, 50 and 100. */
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
        100
      </span>
    </div>
  );
}
