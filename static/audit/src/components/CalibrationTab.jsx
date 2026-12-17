import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { THRESHOLDS } from '../../../../src/contracts.js';
import { decisionOutcome, formatPct, normalizeVerdict, rateToPercent, relativeTime, thresholdFor, toPercent } from '../lib/report.js';
import { EmptyState, ErrorBanner, IssueKey, LoadingBlock, VerdictPill, useNow } from './ui.jsx';

const MIN_T = 55;
const MAX_T = 90;
const MIN_DECISIONS = 3;

/**
 * Calibration: how reviewer decisions tune Ghostline for this project.
 * Mirrors the server rule in src/store/sql.js computeCalibration: agreement on the model's PASS / FAIL
 * calls and the direction of reviews of UNCERTAIN verdicts both move the PASS threshold.
 */
export function CalibrationTab({ projectKey, projectName, reloadToken }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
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
  const decided = Number(data?.decided) || 0;
  const uncertainReviewed = Number(data?.uncertainReviewed) || 0;
  const uncertainApproved = Number(data?.uncertainApproved) || 0;
  const threshold =
    data?.threshold != null
      ? Number(data.threshold)
      : thresholdFor(data?.agreementRate, decided, { reviewed: uncertainReviewed, approved: uncertainApproved });
  const learning = total < MIN_DECISIONS;
  const tally = useMemo(() => {
    const t = { approve: 0, reject: 0 };
    for (const d of recent) t[d.decision === 'approve' ? 'approve' : 'reject'] += 1;
    return t;
  }, [recent]);

  if (!projectKey) {
    return (
      <EmptyState title="Pick a project">
        <p>Calibration is tracked per project, because every site photographs different assets in different light.</p>
      </EmptyState>
    );
  }
  if (loading && !data) return <LoadingBlock label={`Loading calibration for ${projectKey}…`} />;
  if (error && !data) return <ErrorBanner error={error} onRetry={load} />;
  if (!data) return null;

  const delta = Math.round(threshold - THRESHOLDS.PASS_MIN_CONFIDENCE);

  return (
    <>
      <ErrorBanner error={error} onRetry={load} />
      <section className="calib-top">
        <div className="card calib-gauge">
          <span className="eyebrow">{projectName || projectKey} · PASS threshold</span>
          <div className="calib-gauge__num">
            {Math.round(threshold)}
            <small>% confidence</small>
          </div>
          <ThresholdScale value={threshold} />
          <p className="small">
            {learning ? (
              <>
                Using the default of {THRESHOLDS.PASS_MIN_CONFIDENCE}% until {MIN_DECISIONS} reviewer decisions are logged ({total} so far).
              </>
            ) : delta === 0 ? (
              <>Right at the default: reviewers and the model agree about as often as expected.</>
            ) : delta > 0 ? (
              <>
                <strong>Stricter by {delta} points.</strong> Reviewers have been correcting the model’s calls or rejecting fixes it was unsure about,
                so Ghostline now needs more certainty before it auto-passes a fix.
              </>
            ) : (
              <>
                <strong>Relaxed by {-delta} points.</strong> Reviewers keep confirming the model’s calls or approving fixes it was unsure about, so
                fewer borderline fixes need a human.
              </>
            )}
          </p>
        </div>
        <div className="calib-stats">
          <div className="stat stat--discovery">
            <span className="stat__value">{agreement == null ? '–' : formatPct(agreement)}</span>
            <span className="stat__label">Reviewer agreement</span>
            <span className="stat__hint">
              {decided ? `of ${decided} pass/fail call${decided === 1 ? '' : 's'} confirmed` : 'no pass/fail call reviewed yet'}
            </span>
          </div>
          <div className="stat">
            <span className="stat__value">
              {uncertainReviewed ? `${uncertainApproved}/${uncertainReviewed}` : '–'}
            </span>
            <span className="stat__label">Unsure verdicts approved</span>
            <span className="stat__hint">approvals mean the model was too cautious</span>
          </div>
          <div className="stat">
            <span className="stat__value">{total}</span>
            <span className="stat__label">Decisions logged</span>
            <span className="stat__hint">
              {tally.approve} approved · {tally.reject} rejected (recent)
            </span>
          </div>
        </div>
      </section>

      <div className="split">
        <section className="card">
          <header className="card__head">
            <h2>Recent reviewer decisions</h2>
            <span className="muted small">newest first</span>
          </header>
          {recent.length === 0 ? (
            <p className="muted">No decisions yet. Approve or reject an item in the review queue and it shows up here.</p>
          ) : (
            <ul className="decisions">
              {recent.map((d, i) => {
                const outcome = decisionOutcome(d);
                const conf = toPercent(d.modelConfidence);
                return (
                  <li key={`${d.issueKey}-${d.at}-${i}`} className="decision">
                    <span className={`decision__mark decision__mark--${d.decision === 'approve' ? 'approve' : 'reject'}`} aria-hidden="true">
                      {d.decision === 'approve' ? '✓' : '✕'}
                    </span>
                    <div className="decision__body">
                      <div className="decision__line">
                        <IssueKey issueKey={d.issueKey} />
                        <span>
                          Reviewer <strong>{d.decision === 'approve' ? 'approved' : 'rejected'}</strong> · model said
                        </span>
                        <VerdictPill verdict={normalizeVerdict(d.modelVerdict)} size="sm" />
                        {conf != null && <span className="muted small">{conf}%</span>}
                        <span className={`agree ${OUTCOME_LABEL[outcome].cls}`} title={OUTCOME_LABEL[outcome].title}>
                          {OUTCOME_LABEL[outcome].text}
                        </span>
                      </div>
                      {d.defectLabel && <div className="small muted">Defect: {d.defectLabel}</div>}
                      {d.note && <blockquote className="decision__note">{d.note}</blockquote>}
                      <div className="small muted">{relativeTime(d.at, now)}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card how">
          <header className="card__head">
            <h2>How reviewers tune Ghostline</h2>
          </header>
          <p>
            Every decision is logged and used as few-shot examples and adjusts the threshold. Each time you approve or reject a fix:
          </p>
          <ol className="explain-steps">
            <li>
              <strong>It becomes an example.</strong> The latest corrections for this project (defect, what the model said, what you decided and your
              note) are added to the prompt when Claude compares the next before/after crops. The model learns your site’s standard of “fixed”.
            </li>
            <li>
              <strong>It moves the PASS threshold.</strong> Two signals, each once it has 3 decisions. How often reviewers agree with the model’s
              pass/fail calls: below 80% it gets stricter, above it relaxes. And the review queue: approving fixes the model was unsure about
              means it is too cautious, so the bar comes down; rejecting them means the caution was right, so it goes up:
              <code className="formula">threshold = clamp(70 + (0.8 − agreement) × 50 + (0.5 − unsure approved) × 20, 55, 90)</code>
            </li>
            <li>
              <strong>The gate follows.</strong> Only verdicts at or above the threshold auto-pass the Done transition; everything else lands in the review
              queue. Forensic hard flags (reused or pre-dated photos) always fail, whatever the threshold.
            </li>
          </ol>
          <ThresholdCurve agreement={agreement} active={!learning && decided >= MIN_DECISIONS} />
        </section>
      </div>
    </>
  );
}

const OUTCOME_LABEL = {
  agreed: { text: 'agreed', cls: 'agree--yes', title: 'The reviewer confirmed the model’s pass/fail call' },
  corrected: { text: 'corrected', cls: 'agree--no', title: 'The reviewer overruled the model’s pass/fail call' },
  'too-cautious': { text: 'settled: fixed', cls: 'agree--yes', title: 'The model was unsure; the reviewer approved the fix (the model was too cautious)' },
  'caution-confirmed': { text: 'settled: not fixed', cls: 'agree--no', title: 'The model was unsure; the reviewer rejected the fix (the caution was right)' },
};

function ThresholdScale({ value }) {
  const pos = (v) => ((Math.min(MAX_T, Math.max(MIN_T, v)) - MIN_T) / (MAX_T - MIN_T)) * 100;
  return (
    <div className="tscale" aria-hidden="true">
      <div className="tscale__track">
        <span className="tscale__default" style={{ left: `${pos(THRESHOLDS.PASS_MIN_CONFIDENCE)}%` }} title="Default" />
        <span className="tscale__thumb" style={{ left: `${pos(value)}%` }} />
      </div>
      <div className="tscale__labels">
        <span>{MIN_T}% lenient</span>
        <span>default {THRESHOLDS.PASS_MIN_CONFIDENCE}%</span>
        <span>strict {MAX_T}%</span>
      </div>
    </div>
  );
}

/** Pure SVG plot of the calibration rule with the project's current position. */
function ThresholdCurve({ agreement, active }) {
  const W = 320;
  const H = 150;
  const P = { l: 34, r: 10, t: 10, b: 26 };
  const x = (a) => P.l + (a / 100) * (W - P.l - P.r);
  const y = (t) => P.t + (1 - (t - 50) / 45) * (H - P.t - P.b);
  const pts = [];
  for (let a = 0; a <= 100; a += 2) pts.push(`${x(a).toFixed(1)},${y(thresholdFor(a / 100, 99)).toFixed(1)}`);
  const cur = agreement == null ? null : { a: agreement, t: thresholdFor(agreement / 100, 99) };

  return (
    <figure className="curve">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="PASS threshold as a function of reviewer agreement">
        {[55, 70, 90].map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className={`curve__grid ${t === 70 ? 'curve__grid--default' : ''}`} />
            <text x={P.l - 6} y={y(t) + 3} className="curve__tick" textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {[0, 50, 80, 100].map((a) => (
          <text key={a} x={x(a)} y={H - 8} className="curve__tick" textAnchor="middle">
            {a}%
          </text>
        ))}
        <polyline points={pts.join(' ')} className="curve__line" />
        {cur && active && (
          <g>
            <line x1={x(cur.a)} x2={x(cur.a)} y1={y(cur.t)} y2={H - P.b} className="curve__drop" />
            <circle cx={x(cur.a)} cy={y(cur.t)} r="5" className="curve__dot" />
          </g>
        )}
      </svg>
      <figcaption className="muted small">
        x: reviewer agreement · y: PASS threshold{cur && active ? ` · this project: ${formatPct(cur.a)} → ${Math.round(cur.t)}%` : ''}
      </figcaption>
    </figure>
  );
}
