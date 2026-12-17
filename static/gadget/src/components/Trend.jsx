import React, { useId, useRef, useState } from 'react';
import { pct } from '../api.js';
import { useWidth } from '../hooks.js';

const H = 104;
const TOP = 10;
const BOTTOM = 8;

/**
 * Monthly trend. The dashed ghost line is Jira's reported rate for the window; the solid line is the verified
 * fixed rate per month, and the hatched band between them is the gap. Each month is a column you can hover,
 * or focus with the keyboard (arrow keys move between months), to read its counts. Months with no
 * photo-checked tickets leave a break in the line.
 */
export function Trend({ trend, reportedRate }) {
  const [boxRef, width] = useWidth(320);
  const [active, setActive] = useState(null);
  const btnRefs = useRef([]);
  const hatchId = `hatch-${useId().replace(/:/g, '')}`;

  const n = trend.length;
  const W = Math.max(160, width);
  const col = W / n;
  const xs = trend.map((_, i) => (i + 0.5) * col);
  const values = trend.map((t) => t.verifiedRate).filter((v) => v != null);
  const lo = Math.max(0, Math.floor((Math.min(reportedRate ?? 1, ...values) - 0.12) * 10) / 10);
  const y = (v) => TOP + (H - TOP - BOTTOM) * (1 - (v - lo) / (1 - lo || 1));
  const yRep = reportedRate != null ? y(reportedRate) : null;

  // Contiguous runs of months that have evidence.
  const runs = [];
  let cur = [];
  trend.forEach((t, i) => {
    if (t.verifiedRate == null) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push(i);
  });
  if (cur.length) runs.push(cur);

  const lastWithData = trend.map((t) => t.verifiedRate != null).lastIndexOf(true);
  const shown = active ?? (lastWithData >= 0 ? lastWithData : n - 1);
  const t = trend[shown];

  const move = (i) => {
    const next = Math.max(0, Math.min(n - 1, i));
    btnRefs.current[next]?.focus();
  };
  const onKey = (e, i) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') (e.preventDefault(), move(i + 1));
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') (e.preventDefault(), move(i - 1));
    else if (e.key === 'Home') (e.preventDefault(), move(0));
    else if (e.key === 'End') (e.preventDefault(), move(n - 1));
  };

  return (
    <section className="trend" aria-labelledby={`${hatchId}-t`}>
      <h3 id={`${hatchId}-t`} className="sub">
        By month
      </h3>
      <p className="trend__readout" aria-live="polite">
        <span className="trend__month">{t.label}</span>{' '}
        {t.verifiedRate != null ? (
          <>
            <strong className="trend__rate">{pct(t.verifiedRate)}</strong> verified fixed
            <span className="trend__detail">
              {t.verified} verified, {t.broken} still broken, {t.review} need review, {t.unverified} not checked, of {t.done} Done
            </span>
          </>
        ) : (
          <>
            no photo-checked tickets
            <span className="trend__detail">{t.done} marked Done, none checked against photos</span>
          </>
        )}
      </p>

      <div className="trend__plot" ref={boxRef} onMouseLeave={() => setActive(null)}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="trend__svg" aria-hidden="true">
          <defs>
            <pattern id={hatchId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="5" className="trend__hatch" />
            </pattern>
          </defs>

          {/* active month column */}
          <rect className="trend__col" x={shown * col + 2} y="0" width={col - 4} height={H} rx="4" />

          {yRep != null &&
            runs.map((run) => {
              const pts = run.map((i) => [xs[i], y(trend[i].verifiedRate)]);
              const x0 = run.length === 1 ? xs[run[0]] - 6 : pts[0][0];
              const x1 = run.length === 1 ? xs[run[0]] + 6 : pts[pts.length - 1][0];
              const top = `M${x0},${yRep} L${x1},${yRep}`;
              const bottom = run.length === 1 ? `L${x1},${pts[0][1]} L${x0},${pts[0][1]}` : pts.slice().reverse().map(([px, py]) => `L${px},${py}`).join(' ');
              return <path key={`g${run[0]}`} d={`${top} ${bottom} Z`} fill={`url(#${hatchId})`} className="trend__gap" />;
            })}

          {yRep != null && <line className="trend__reported" x1={0} x2={W} y1={yRep} y2={yRep} />}

          {runs.map((run) =>
            run.length > 1 ? (
              <polyline key={`l${run[0]}`} className="trend__verified" points={run.map((i) => `${xs[i]},${y(trend[i].verifiedRate)}`).join(' ')} />
            ) : null,
          )}
          {trend.map((m, i) =>
            m.verifiedRate != null ? (
              <circle key={m.month} className={`trend__dot ${i === shown ? 'is-on' : ''}`} cx={xs[i]} cy={y(m.verifiedRate)} r={i === shown ? 4.5 : 3} />
            ) : null,
          )}
          {yRep != null && (
            <text className="trend__replabel" x={W - 4} y={yRep - 6} textAnchor="end">
              {pct(reportedRate)} reported
            </text>
          )}

          {/* hover targets */}
          {trend.map((m, i) => (
            <rect key={`h${m.month}`} x={i * col} y="0" width={col} height={H} fill="transparent" onMouseEnter={() => setActive(i)} />
          ))}
        </svg>

        <div className="trend__months" style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
          {trend.map((m, i) => (
            <button
              key={m.month}
              ref={(el) => (btnRefs.current[i] = el)}
              type="button"
              className={`trend__mbtn ${i === shown ? 'is-on' : ''}`}
              onFocus={() => setActive(i)}
              onMouseEnter={() => setActive(i)}
              onKeyDown={(e) => onKey(e, i)}
              tabIndex={i === shown ? 0 : -1}
              aria-label={`${m.label}: ${m.verifiedRate != null ? `${pct(m.verifiedRate)} verified fixed` : 'no photo-checked tickets'}`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
