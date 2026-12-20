import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { THRESHOLDS } from '../../../../src/contracts.js';
import { curveMarkThreshold, decisionOutcome, normalizeVerdict, rateToPercent, thresholdFor, toPercent } from '../lib/report.js';
import { EmptyState, ErrorBanner, IssueKey, LoadingBlock, useNow } from './ui.jsx';
import { VerdictGlyph } from './Icons.jsx';
import { agoWords, certaintyWord, verdictWord } from './copy.js';
import { Ruler } from './AssigneeChart.jsx';

const MIN_T = 55;
const MAX_T = 90;
const MIN_DECISIONS = 3;
const CORRECTIONS_SHOWN = 6;
const OUTCOME_LABEL = {
  agreed: 'Agreed',
  corrected: 'Corrected',
  'too-cautious': 'Was too cautious',
  'caution-confirmed': 'Right to be unsure',
};

/**
 * Calibration: how reviewer decisions tune Ghostline for this project. It reads like an instrument calibration
 * sheet: a strip plot of each verdict's certainty with the reviewer's decision, and the needle (threshold).
 * Mirrors the server rule in src/store/sql.js computeCalibration: 70 + (0.8 - agreement on PASS/FAIL calls) * 50
 * once there are 3 such decisions, + (0.5 - share of uncertain verdicts approved) * 20 once 3 uncertain verdicts
 * were reviewed, clamped to 55..90.
 */
export function CalibrationTab({ projectKey, projectName, reloadToken }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [allCorrections, setAllCorrections] = useState(false);
  const now = useNow();

  const load = useCallback(async () => {
    if (!projectKey) return;
    setLoading(true);
    try {
      setData(await api.getCalibration(projectKey));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    setData(null);
    load();
  }, [load, reloadToken]);

  const recent = useMemo(() => (Array.isArray(data?.recent) ? data.recent : []), [data]);
  const total = Number(data?.total) || 0;
  const agreement = data?.agreementRate == null ? null : rateToPercent(data.agreementRate);
  // `decided` = reviews of the model's PASS / FAIL calls; reviews of uncertain verdicts move the threshold by direction.
  const decided = data?.decided != null ? Number(data.decided) || 0 : total;
  const uncertainReviewed = Number(data?.uncertainReviewed) || 0;
  const uncertainApproved = Number(data?.uncertainApproved) || 0;
  const threshold =
    data?.threshold != null
      ? Number(data.threshold)
      : thresholdFor(data?.agreementRate, decided, { reviewed: uncertainReviewed, approved: uncertainApproved });
  // The server says whether reviewer decisions move the threshold yet (older backends: derive it).
  const learning =
    typeof data?.calibrated === 'boolean' ? !data.calibrated : decided < MIN_DECISIONS && uncertainReviewed < MIN_DECISIONS;

  if (!projectKey) {
    return (
      <EmptyState title="Pick a project">
        <p>Calibration is kept per project, because every site photographs different things in different light.</p>
      </EmptyState>
    );
  }
  if (loading && !data) return <LoadingBlock label={`Loading calibration for ${projectKey}`} />;
  if (error && !data) return <ErrorBanner error={error} onRetry={load} what="Calibration" />;
  if (!data) return null;

  const T = Math.round(threshold);
  // The starting point is the admin's PASS minimum (Ghostline settings), not always the built-in 70.
  const D = Number.isFinite(Number(data?.passMinConfidence)) && data?.passMinConfidence != null ? Math.round(Number(data.passMinConfidence)) : THRESHOLDS.PASS_MIN_CONFIDENCE;
  const base = D === THRESHOLDS.PASS_MIN_CONFIDENCE ? `the default of ${D}%` : `the minimum of ${D}% set in Ghostline settings`;
  // Only the reviewers' part of the shift: the admin minimum is already in D.
  const delta = T - D;
  const agreeN = agreement == null ? 0 : Math.round((agreement / 100) * decided);
  const label = projectName || projectKey;

  return (
    <div className="calib">
      <ErrorBanner error={error} onRetry={load} what="Calibration" />
      <section className="calib__head">
        <h2 className="title">How reviewers have corrected Ghostline in {label}</h2>
        {learning ? (
          <p className="lede">
            Ghostline starts tuning after the first {MIN_DECISIONS} reviewer decisions in this project. {total === 0 ? 'None yet.' : `${total} so far.`} Until
            then it verifies a fix on its own at {D}% certainty or more.
          </p>
        ) : (
          <p className="lede">
            {decided > 0 ? `Reviewers agreed with ${agreeN} of ${decided} automatic pass or fail verdicts. ` : ''}
            {uncertainReviewed > 0
              ? `Of ${uncertainReviewed} verdicts Ghostline was unsure about, reviewers approved ${uncertainApproved}. `
              : ''}
            Ghostline now verifies a fix on its own at {T}% certainty or more
            {delta === 0
              ? `, ${base}.`
              : delta > 0
                ? `, ${delta} points stricter than ${base}, because reviewers have been overruling it or rejecting fixes it was unsure about.`
                : `, ${-delta} points more relaxed than ${base}, because reviewers keep confirming it or approving fixes it was unsure about.`}
          </p>
        )}
      </section>

      <section className="block">
        <header className="block__head">
          <h2>Certainty of each verdict, with the reviewer's decision</h2>
        </header>
        <StripPlot recent={recent} threshold={T} learning={learning} />
      </section>

      <div className="insights">
        <section className="block">
          <header className="block__head">
            <h2>Corrections Ghostline learns from</h2>
            <p className="block__sub">The most recent decisions go into the prompt as examples the next time Ghostline compares close-ups in {projectKey}.</p>
          </header>
          {recent.length === 0 ? (
            <p className="muted">No decisions yet. Approve or reject a fix in the review queue and it appears here.</p>
          ) : (
            <ul className="corrections">
              {(allCorrections ? recent : recent.slice(0, CORRECTIONS_SHOWN)).map((d, i) => {
                const outcome = decisionOutcome(d);
                const agrees = outcome === 'agreed' || outcome === 'caution-confirmed';
                const conf = toPercent(d.modelConfidence);
                const mv = normalizeVerdict(d.modelVerdict);
                const approved = d.decision === 'approve';
                return (
                  <li key={`${d.issueKey}-${d.at}-${i}`} className="correction">
                    <VerdictGlyph verdict={approved ? 'pass' : 'fail'} />
                    <div className="correction__body">
                      <p className="correction__line">
                        <IssueKey issueKey={d.issueKey} /> {approved ? 'Approved' : 'Rejected'} by a reviewer. Ghostline said {verdictWord(mv).toLowerCase()}
                        {conf != null ? ` (${certaintyWord(conf).toLowerCase()}, ${conf}%)` : ''}.{' '}
                        <span className={`agree ${agrees ? 'agree--yes' : 'agree--no'}`}>{OUTCOME_LABEL[outcome]}</span>
                      </p>
                      {d.note && <blockquote className="correction__note">{d.note}</blockquote>}
                      <p className="correction__meta">
                        {d.defectLabel ? `${d.defectLabel.charAt(0).toUpperCase()}${d.defectLabel.slice(1)}, ` : ''}
                        {agoWords(d.at, now)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {recent.length > CORRECTIONS_SHOWN && (
            <button type="button" className="btn btn--subtle corrections__more" onClick={() => setAllCorrections((v) => !v)}>
              {allCorrections ? 'Show fewer' : `Show all ${recent.length}`}
            </button>
          )}
        </section>

        <section className="block">
          <header className="block__head">
            <h2>How the threshold moves</h2>
          </header>
          <dl className="punch">
            <div className="punch__row">
              <dt>Examples</dt>
              <dd>Each decision, with your note, becomes an example of what fixed means at this site.</dd>
            </div>
            <div className="punch__row">
              <dt>Threshold</dt>
              <dd>
                Below 80% agreement with Ghostline's pass and fail verdicts, the threshold rises half a point for every point of disagreement; above 80% it
                relaxes. Approving fixes it was unsure about lowers it, rejecting them raises it (up to 10 points either way). Reviewers move it at most{' '}
                {THRESHOLDS.PASS_MIN_CONFIDENCE - MIN_T} points down and {MAX_T - THRESHOLDS.PASS_MIN_CONFIDENCE} points up from {D}%, and it always stays between 50% and 99%.
              </dd>
            </div>
            <div className="punch__row">
              <dt>Done gate</dt>
              <dd>Verdicts at or above the threshold pass on their own. The rest come to the review queue. A reused or back-dated photo always fails.</dd>
            </div>
          </dl>
          <ThresholdCurve agreement={agreement} active={!learning} threshold={T} base={D} />
        </section>
      </div>
    </div>
  );
}

/**
 * Strip plot on a 0 to 100 ruler: approved decisions as viridian circles, rejected as redline squares,
 * at the certainty Ghostline had. The threshold is the graphite needle.
 */
function StripPlot({ recent, threshold, learning }) {
  const rows = [
    { id: 'approve', label: 'Approved', glyph: 'pass' },
    { id: 'reject', label: 'Rejected', glyph: 'fail' },
  ];
  const points = recent
    .map((d) => ({ d, c: toPercent(d.modelConfidence) }))
    .filter((p) => p.c != null);
  const placed = (id) => {
    const seen = new Map();
    return points
      .filter((p) => (p.d.decision === 'approve' ? 'approve' : 'reject') === id)
      .map((p) => {
        const bucket = Math.round(p.c / 2);
        const n = seen.get(bucket) || 0;
        seen.set(bucket, n + 1);
        return { ...p, lift: n };
      });
  };
  const approvedN = points.filter((p) => p.d.decision === 'approve').length;
  return (
    <figure
      className="strip"
      aria-label={`${approvedN} approved and ${points.length - approvedN} rejected decisions plotted by Ghostline's certainty. The threshold is at ${threshold}%.`}
    >
      <div className="strip__plot">
        {rows.map((r) => (
          <div key={r.id} className="strip__row">
            <span className="strip__label">
              <VerdictGlyph verdict={r.glyph} size={14} />
              {r.label}
            </span>
            <span className="strip__lane">
              {placed(r.id).map(({ d, c, lift }, i) => (
                <span
                  key={`${d.issueKey}-${i}`}
                  className={`strip__mark strip__mark--${r.id}`}
                  style={{ left: `${c}%`, '--lift': lift }}
                  title={`${d.issueKey}: Ghostline ${c}% certain, ${r.label.toLowerCase()}`}
                />
              ))}
            </span>
          </div>
        ))}
        <span className="strip__needle" style={{ '--t-num': threshold / 100 }} aria-hidden="true">
          <span className="strip__needle-label" data-gl-numeric>
            Threshold {threshold}%{learning ? ', default' : ''}
          </span>
        </span>
      </div>
      <Ruler className="strip__ruler" />
      {points.length === 0 && <figcaption className="caption">Decisions appear here as reviewers approve or reject fixes.</figcaption>}
    </figure>
  );
}

/** Rendered width of an element, so a chart can draw at 1:1 and keep its labels at 12px at any width. */
function useWidth(fallback) {
  const ref = useRef(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next) setW((cur) => (cur === next ? cur : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/**
 * The calibration rule as a drafted curve, with this project's position as a registration mark. Drawn at 1:1 in
 * screen pixels on the shared ruler (minor ticks every 10, major at 0, 50 and 100, 12px labels).
 */
function ThresholdCurve({ agreement, active, threshold, base }) {
  const [boxRef, boxW] = useWidth(420);
  const W = Math.max(260, Math.min(520, boxW));
  const H = 168;
  const P = { l: 40, r: 16, t: 12, b: 30 };
  const x = (a) => P.l + (a / 100) * (W - P.l - P.r);
  const y = (t) => P.t + (1 - (t - 50) / 45) * (H - P.t - P.b);
  const pts = [];
  for (let a = 0; a <= 100; a += 2) pts.push(`${x(a).toFixed(1)},${y(thresholdFor(a / 100, 99)).toFixed(1)}`);
  // The mark sits at the project's real threshold (the number in the lede), less the admin shift the curve is not drawn with.
  const cur = agreement == null ? null : { a: agreement, t: curveMarkThreshold(threshold, base) };

  return (
    <figure className="curve" ref={boxRef}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Threshold as reviewer agreement changes${cur && active ? `. This project: ${Math.round(cur.a)}% agreement, threshold ${threshold}%` : ''}`}>
        {[55, 70, 90].map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className={`curve__grid ${t === 70 ? 'curve__grid--default' : ''}`} />
            <text x={P.l - 6} y={y(t) + 4} className="curve__tick" textAnchor="end">
              {t}%
            </text>
          </g>
        ))}
        <line x1={P.l} x2={W - P.r} y1={H - P.b} y2={H - P.b} className="curve__axis" />
        {Array.from({ length: 11 }, (_, i) => (
          <line key={i} x1={x(i * 10)} x2={x(i * 10)} y1={H - P.b} y2={H - P.b + (i % 5 === 0 ? 8 : 4)} className={i % 5 === 0 ? 'curve__axis curve__axis--major' : 'curve__axis'} />
        ))}
        {[0, 50, 100].map((a) => (
          <text key={a} x={x(a)} y={H - 4} className="curve__tick" textAnchor={a === 0 ? 'start' : a === 100 ? 'end' : 'middle'}>
            {a}%
          </text>
        ))}
        <polyline points={pts.join(' ')} className="curve__line" />
        {cur && active && (
          <g className="curve__mark">
            <line x1={x(cur.a)} x2={x(cur.a)} y1={y(cur.t)} y2={H - P.b} className="curve__drop" />
            <circle cx={x(cur.a)} cy={y(cur.t)} r="5" className="curve__dot" />
            <line x1={x(cur.a) - 9} x2={x(cur.a) + 9} y1={y(cur.t)} y2={y(cur.t)} className="curve__cross" />
            <line x1={x(cur.a)} x2={x(cur.a)} y1={y(cur.t) - 9} y2={y(cur.t) + 9} className="curve__cross" />
          </g>
        )}
      </svg>
      <figcaption className="caption">Across: reviewer agreement. Up: the threshold. The mark is this project.</figcaption>
    </figure>
  );
}
