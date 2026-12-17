import React from 'react';
import { pct } from '../api.js';

const W = 320;
const H = 96;
const PAD_L = 4;
const PAD_R = 38; // room for end labels
const TOP = 8;
const PLOT_H = 52; // rate lines
const VOL_TOP = TOP + PLOT_H + 8;
const VOL_H = 14; // done-volume bars
const LABEL_Y = H - 2;

/**
 * Pure-SVG monthly trend: dashed line = Jira's reported rate (what "Done" claims), solid line = verified
 * fixed rate per month, faint bars = Done volume. Months without photo-checked tickets leave a gap.
 */
export function Trend({ trend, reportedRate }) {
  const n = trend.length;
  const xs = trend.map((_, i) => PAD_L + (n === 1 ? 0 : (i * (W - PAD_L - PAD_R)) / (n - 1)));
  const values = trend.map((t) => t.verifiedRate).filter((v) => v != null);
  const lo = Math.max(0, Math.floor((Math.min(reportedRate ?? 1, ...values) - 0.1) * 10) / 10);
  const y = (v) => TOP + PLOT_H - ((v - lo) / (1 - lo || 1)) * PLOT_H;
  const maxDone = Math.max(1, ...trend.map((t) => t.done));

  // Split the verified series into contiguous segments (skip months with no evidence).
  const segments = [];
  let cur = [];
  trend.forEach((t, i) => {
    if (t.verifiedRate == null) {
      if (cur.length) segments.push(cur);
      cur = [];
    } else cur.push([xs[i], y(t.verifiedRate)]);
  });
  if (cur.length) segments.push(cur);
  const lastIdx = trend.map((t) => t.verifiedRate != null).lastIndexOf(true);
  // End labels: keep the two values legible when the lines are close.
  let yRep = reportedRate != null ? y(reportedRate) + 3 : null;
  let yVer = lastIdx >= 0 ? y(trend[lastIdx].verifiedRate) + 3 : null;
  if (yRep != null && yVer != null && Math.abs(yVer - yRep) < 11) {
    const mid = (yRep + yVer) / 2;
    yRep = mid - 5.5;
    yVer = mid + 5.5;
  }
  const barW = Math.max(4, Math.min(12, (W - PAD_L - PAD_R) / n / 4));

  return (
    <section className="trend" aria-label="Monthly trend">
      <div className="trend__head">
        <h3 className="section-title">By month</h3>
        <span className="trend__key">
          <span><i className="key key--reported" aria-hidden="true" /> Reported</span>
          <span><i className="key key--verified" aria-hidden="true" /> Verified</span>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="trend__svg" role="img" aria-label={trend.map((t) => `${t.label}: ${pct(t.verifiedRate)} verified of ${t.done} Done`).join('; ')}>
        {/* Done volume */}
        {trend.map((t, i) => {
          const h = (t.done / maxDone) * VOL_H;
          return <rect key={`v${t.month}`} className="trend__vol" x={i === 0 ? xs[i] : i === n - 1 ? xs[i] - barW : xs[i] - barW / 2} y={VOL_TOP + VOL_H - h} width={barW} height={h} rx="2"><title>{`${t.label}: ${t.done} Done`}</title></rect>;
        })}
        {reportedRate != null && (
          <>
            <line className="trend__reported" x1={PAD_L} x2={W - PAD_R} y1={y(reportedRate)} y2={y(reportedRate)} />
            <text className="trend__end trend__end--reported" x={W - PAD_R + 8} y={yRep}>{pct(reportedRate)}</text>
          </>
        )}
        {segments.map((seg, i) => (
          <React.Fragment key={i}>
            {seg.length > 1 && (
              <path
                className="trend__area"
                d={`M${seg[0][0]},${TOP + PLOT_H} ${seg.map(([px, py]) => `L${px},${py}`).join(' ')} L${seg[seg.length - 1][0]},${TOP + PLOT_H} Z`}
              />
            )}
            <polyline className="trend__verified" points={seg.map((p) => p.join(',')).join(' ')} />
          </React.Fragment>
        ))}
        {trend.map((t, i) =>
          t.verifiedRate != null ? (
            <circle key={`p${t.month}`} className="trend__dot" cx={xs[i]} cy={y(t.verifiedRate)} r={i === lastIdx ? 3.5 : 2.5}>
              <title>{`${t.label}: ${pct(t.verifiedRate)} verified (${t.verified}/${t.judged} photo-checked)`}</title>
            </circle>
          ) : null,
        )}
        {lastIdx >= 0 && (
          <text className="trend__end trend__end--verified" x={W - PAD_R + 8} y={yVer}>
            {pct(trend[lastIdx].verifiedRate)}
          </text>
        )}
        {trend.map((t, i) => (
          <text key={`l${t.month}`} className="trend__label" x={xs[i]} y={LABEL_Y} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>
            {t.label}
          </text>
        ))}
      </svg>
    </section>
  );
}
