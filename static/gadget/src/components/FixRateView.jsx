import React from 'react';
import { pct } from '../api.js';
import { openAudit } from '../nav.js';
import { GhostMark } from './GhostMark.jsx';
import { Trend } from './Trend.jsx';
import { Offenders } from './Offenders.jsx';

const SEGMENTS = [
  { key: 'verified', label: 'verified fixed', tone: 'pass' },
  { key: 'broken', label: 'still broken', tone: 'fail' },
  { key: 'review', label: 'need review', tone: 'review' },
  { key: 'unverified', label: 'not photo-checked', tone: 'none' },
];

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const plural = (n, one, many) => (n === 1 ? one : many);

export function FixRateView({ data, refreshing, onRefresh }) {
  const { projectKey, days, reported, verified, gapPts, breakdown, trend, offenders, auditRun } = data;
  const hasEvidence = verified.rate != null;
  const gapTickets = hasEvidence ? Math.max(0, Math.round((gapPts / 100) * reported.active)) : 0;
  const total = SEGMENTS.reduce((s, seg) => s + (breakdown[seg.key] || 0), 0);
  const auditDate = auditRun && fmtDate(auditRun.finishedAt || auditRun.startedAt);

  return (
    <article className={`fr ${hasEvidence ? '' : 'fr--no-evidence'} ${refreshing ? 'is-refreshing' : ''}`} aria-busy={refreshing || undefined}>
      <header className="fr__head">
        <GhostMark />
        <h2 className="fr__scope">
          <span className="fr__project">{projectKey}</span> Done tickets, last {days} days
        </h2>
        <button type="button" className="icon-btn" onClick={onRefresh} disabled={refreshing} aria-label="Refresh">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </header>

      <div className="fr__body">
        <section className="fr__lead" aria-label="Reported resolved compared with verified fixed">
          <Contrast reported={reported} verified={verified} hasEvidence={hasEvidence} />

          {hasEvidence ? (
            gapPts > 0 ? (
              <p className="gap" role="status">
                <span className="gap__pts">{gapPts} points</span> of Jira's resolved rate didn't hold up
                {gapTickets > 0 && (
                  <>
                    : about {gapTickets} Done {plural(gapTickets, 'ticket', 'tickets')} aren't fixed.{' '}
                  </>
                )}
                {gapTickets === 0 && '. '}
                <button type="button" className="link" onClick={() => openAudit({ project: projectKey, status: 'broken' })}>
                  See which
                </button>
              </p>
            ) : (
              <p className="gap gap--clear" role="status">
                Every photo-checked Done ticket is verified fixed. Jira's rate holds up.
              </p>
            )
          ) : (
            <p className="gap gap--none">
              An audit checks this project's closed tickets against their before and after photos.{' '}
              <button type="button" className="link" onClick={() => openAudit({ project: projectKey })}>
                Run an audit
              </button>
            </p>
          )}

          {total > 0 && verified.judged > 0 && (
            <ul className="mix" aria-label={`What the ${reported.done} Done tickets are made of`}>
              {SEGMENTS.map((s) => (
                <li key={s.key} className={`mix__item mix__item--${s.tone}`}>
                  <i className="mix__sw" aria-hidden="true" />
                  <strong>{breakdown[s.key] || 0}</strong> {s.label}
                </li>
              ))}
            </ul>
          )}
        </section>

        {((trend?.length > 1 && hasEvidence) || offenders?.length > 0) && (
          <div className="fr__side">
            {trend?.length > 1 && hasEvidence && <Trend trend={trend} reportedRate={reported.rate} />}
            {offenders?.length > 0 && <Offenders offenders={offenders} projectKey={projectKey} />}
          </div>
        )}
      </div>

      <footer className="fr__foot">
        <span>
          {verified.judged > 0
            ? `${verified.judged} of ${reported.done} Done tickets photo-checked (${pct(verified.coverage)})`
            : 'No Done tickets photo-checked yet'}
          {auditDate && `. Last audit ${auditDate}.`}
        </span>
        <button type="button" className="link" onClick={() => openAudit({ project: projectKey })}>
          Open audit
        </button>
      </footer>
    </article>
  );
}

/**
 * The money shot. Jira's reported figure is drawn as a ghost (outline only, like the translucent "before"
 * overlay in the capture screen) and the photo-verified figure sits solid in front of it. The gauge underneath
 * shows the same thing on one 0-100% scale: the ghost outline reaches the reported rate, the solid fill stops
 * at the verified rate, and the hatched stretch between them is the gap.
 */
function Contrast({ reported, verified, hasEvidence }) {
  const r = clamp01(reported.rate);
  const v = hasEvidence ? clamp01(verified.rate) : 0;
  return (
    <div className="contrast" style={{ '--r': r, '--v': v }}>
      <div className="figs">
        <p className="fig fig--reported">
          <Figure ratio={reported.rate} />
          <span className="fig__cap">
            reported resolved
            <span className="fig__detail">
              {reported.done} of {reported.active} marked Done
            </span>
          </span>
        </p>
        <p className="fig fig--verified">
          {hasEvidence ? (
            <>
              <Figure ratio={verified.rate} />
              <span className="fig__cap">
                verified fixed
                <span className="fig__detail">proven by before and after photos</span>
              </span>
            </>
          ) : (
            <span className="fig__cap fig__cap--pending">
              Nothing photo-verified yet
            </span>
          )}
        </p>
      </div>

      <div
        className="gauge"
        role="img"
        aria-label={
          hasEvidence
            ? `Reported resolved ${pct(reported.rate)}, verified fixed ${pct(verified.rate)}`
            : `Reported resolved ${pct(reported.rate)}, nothing verified yet`
        }
      >
        <span className="gauge__ghost" />
        {hasEvidence && <span className="gauge__gap" />}
        {hasEvidence && <span className="gauge__fill" />}
      </div>
    </div>
  );
}

/** "95" large with a half-size "%" so the two overlapping figures collide on digits, not on percent signs. */
function Figure({ ratio }) {
  const text = pct(ratio);
  const n = text.endsWith('%') ? text.slice(0, -1) : text;
  return (
    <span className="fig__num">
      {n}
      {n !== text && <span className="fig__pct">%</span>}
    </span>
  );
}

function clamp01(x) {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}
