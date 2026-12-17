import React from 'react';
import { router } from '@forge/bridge';
import { pct } from '../api.js';
import { GhostMark } from './GhostMark.jsx';
import { Trend } from './Trend.jsx';

const SEGMENTS = [
  { key: 'verified', label: 'Verified fixed', tone: 'success' },
  { key: 'broken', label: 'Still broken', tone: 'danger' },
  { key: 'review', label: 'Needs review', tone: 'warning' },
  { key: 'unverified', label: 'Unverified', tone: 'neutral' },
];

function openAudit() {
  router.open({ target: 'module', moduleKey: 'ghostline-audit' }).catch(() => {});
}

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function FixRateView({ data, refreshing, onRefresh }) {
  const { projectKey, days, reported, verified, gapPts, breakdown, trend, offenders, auditRun } = data;
  const hasEvidence = verified.rate != null;
  const gapTickets = hasEvidence ? Math.max(0, Math.round((gapPts / 100) * reported.active)) : 0;
  const total = SEGMENTS.reduce((s, seg) => s + (breakdown[seg.key] || 0), 0);

  return (
    <div className={`fr ${refreshing ? 'is-refreshing' : ''}`}>
      <header className="fr__head">
        <div className="fr__brand">
          <GhostMark />
          <div>
            <h2>Real fix rate</h2>
            <p className="muted small">
              {projectKey} · last {days} days
            </p>
          </div>
        </div>
        <button type="button" className="btn btn--icon" onClick={onRefresh} disabled={refreshing} title="Refresh" aria-label="Refresh">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </header>

      {/* Hero: Jira's story vs Ghostline's evidence */}
      <section className="hero" aria-label="Reported versus verified">
        <div className="hero__cell hero__cell--reported">
          <span className="hero__label">Reported resolved</span>
          <span className="hero__num">{pct(reported.rate)}</span>
          <span className="hero__sub">
            Jira "Done": {reported.done} of {reported.active}
          </span>
        </div>
        <div className="hero__vs" aria-hidden="true">vs</div>
        <div className="hero__cell hero__cell--verified">
          <span className="hero__label">
            <GhostMark size={12} /> Verified fixed
          </span>
          <span className="hero__num">{pct(verified.rate)}</span>
          <span className="hero__sub">
            {hasEvidence ? `Photo-proven by Ghostline` : 'No photo evidence yet'}
          </span>
        </div>
      </section>

      {hasEvidence ? (
        gapPts > 0 ? (
          <p className="gap" role="status">
            <strong className="gap__pts">{gapPts} pts</strong>
            <span>
              of "Done" isn't fixed
              {gapTickets > 0 && <span className="gap__sub"> · about {gapTickets} ticket{gapTickets === 1 ? '' : 's'}</span>}
            </span>
          </p>
        ) : (
          <p className="gap gap--ok" role="status">
            <strong className="gap__pts">0 pts</strong>
            <span>gap: every checked "Done" is verified</span>
          </p>
        )
      ) : (
        <p className="gap gap--none">
          Run a Ghostline audit to check this project's closed tickets against their photos.
        </p>
      )}

      {/* Composition of Done tickets */}
      {total > 0 && (
        <section className="mix" aria-label="Done tickets by Ghostline status">
          <div className="mix__bar" role="img" aria-label={SEGMENTS.map((s) => `${s.label} ${breakdown[s.key]}`).join(', ')}>
            {SEGMENTS.map((s) =>
              breakdown[s.key] > 0 ? (
                <span
                  key={s.key}
                  className={`mix__seg mix__seg--${s.tone}`}
                  style={{ flexGrow: breakdown[s.key] }}
                  title={`${s.label}: ${breakdown[s.key]}`}
                />
              ) : null,
            )}
          </div>
          <ul className="mix__legend">
            {SEGMENTS.map((s) => (
              <li key={s.key}>
                <i className={`sw sw--${s.tone}`} aria-hidden="true" />
                {s.label} <strong>{breakdown[s.key]}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}

      {trend?.length > 1 && <Trend trend={trend} reportedRate={reported.rate} />}

      {offenders?.length > 0 && (
        <section className="off" aria-label="Lowest verified fix rate">
          <h3 className="section-title">Lowest verified fix rate</h3>
          <ol className="off__list">
            {offenders.map((o) => (
              <li key={o.name} className="off__row">
                <span className="off__name" title={o.name}>{o.name}</span>
                <span className="off__bar" aria-hidden="true">
                  {o.verified > 0 && <span className="mix__seg mix__seg--success" style={{ flexGrow: o.verified }} />}
                  {o.broken > 0 && <span className="mix__seg mix__seg--danger" style={{ flexGrow: o.broken }} />}
                  {o.review > 0 && <span className="mix__seg mix__seg--warning" style={{ flexGrow: o.review }} />}
                </span>
                <span className="off__rate">
                  <strong>{pct(o.verifiedRate)}</strong>
                  <small>
                    {o.verified}/{o.judged} verified
                  </small>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <footer className="fr__foot">
        <span className="muted small">
          {verified.judged > 0
            ? `${verified.judged} of ${reported.done} Done photo-checked (${pct(verified.coverage)})`
            : 'No Done tickets photo-checked yet'}
          {auditRun && fmtDate(auditRun.finishedAt || auditRun.startedAt) && ` · audit ${fmtDate(auditRun.finishedAt || auditRun.startedAt)}`}
        </span>
        <button type="button" className="btn btn--link" onClick={openAudit}>
          Open Ghostline Audit →
        </button>
      </footer>
    </div>
  );
}
