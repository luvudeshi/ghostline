import React, { useRef, useState } from 'react';
import { pct } from '../api.js';

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * By month, in the same encoding as the paired bars, stood upright: solid viridian up to the month's verified
 * rate, then Needs review (stipple) and Still broken (hatch) up to the reported rate, in the v2 good-to-bad order.
 * Months with nothing checked are an empty outline.
 * Hover a month, or focus it (arrow keys move between months), to read its counts above the columns.
 */
export function Trend({ trend, reportedRate }) {
  const [active, setActive] = useState(null);
  const btnRefs = useRef([]);
  const n = trend.length;
  const r = Number.isFinite(reportedRate) ? Math.min(1, Math.max(0, reportedRate)) : 1;

  const lastWithData = trend.map((t) => t.verifiedRate != null).lastIndexOf(true);
  const shown = active ?? (lastWithData >= 0 ? lastWithData : n - 1);
  const t = trend[shown];

  const move = (i) => btnRefs.current[Math.max(0, Math.min(n - 1, i))]?.focus();
  const onKey = (e, i) => {
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  return (
    <section className="trend" aria-labelledby="trend-title">
      <h3 id="trend-title" className="sub">
        By month
      </h3>
      <p className="trend__readout">
        <span className="trend__month">{t.label}</span>{' '}
        {t.judged > 0 ? (
          <>
            {t.verified} of {t.judged} checked work items verified.{' '}
            <span className="trend__detail">
              {t.broken} still broken, {t.review} {plural(t.review, 'needs', 'need')} review
              {t.unverified > 0 ? `, ${t.unverified} of ${t.done} Done not checked` : ''}
            </span>
          </>
        ) : !t.done ? (
          <>no work items closed as Done.</>
        ) : (
          <>
            nothing checked.{' '}
            <span className="trend__detail">
              {t.done} Done work {plural(t.done, 'item', 'items')}, none with a before and after photo checked
            </span>
          </>
        )}
      </p>

      <div className="months" style={{ '--n': n, '--r': r }} onMouseLeave={() => setActive(null)}>
        {trend.map((m, i) => {
          const v = m.verifiedRate != null ? Math.min(1, Math.max(0, m.verifiedRate)) : null;
          // v2 order, bottom to top: Verified, Needs review, Still broken, together reaching the reported rate.
          const rest = Math.max(0, r - (v ?? 0));
          const bad = (m.review || 0) + (m.broken || 0);
          const mr = bad > 0 ? (rest * (m.review || 0)) / bad : 0;
          const mb = bad > 0 ? rest - mr : rest;
          return (
            <button
              key={m.month}
              ref={(el) => (btnRefs.current[i] = el)}
              type="button"
              className={`month ${i === shown ? 'is-on' : ''}`}
              style={{ '--v': v ?? 0, '--mr': mr, '--mb': mb }}
              onFocus={() => setActive(i)}
              onMouseEnter={() => setActive(i)}
              onKeyDown={(e) => onKey(e, i)}
              tabIndex={i === shown ? 0 : -1}
              aria-label={`${m.label}: ${v != null ? `${pct(v)} verified fixed, ${m.verified} of ${m.judged} checked, ${m.broken || 0} still broken, ${m.review || 0} ${plural(m.review || 0, 'needs', 'need')} review` : !m.done ? 'no work items closed as Done' : 'nothing checked'}`}
            >
              <span className="month__col" aria-hidden="true">
                {v != null ? (
                  <>
                    <span className="month__fill" />
                    {mr > 0 && <span className="month__review" />}
                    {mb > 0 && <span className="month__broken" />}
                  </>
                ) : (
                  <span className="month__none" />
                )}
              </span>
              <span className="month__label">{m.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
