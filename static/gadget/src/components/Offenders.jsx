import React from 'react';
import { pct } from '../api.js';
import { openAudit } from '../nav.js';

/** Assignees with the lowest verified share of their photo-checked Done tickets. Each row opens the audit filtered to them. */
export function Offenders({ offenders, projectKey }) {
  return (
    <section className="off" aria-labelledby="off-title">
      <h3 id="off-title" className="sub">Lowest verified fix rate</h3>
      <ol className="off__list">
        {offenders.map((o) => {
          const judged = o.judged || 0;
          const share = (n) => (judged > 0 ? `${(n / judged) * 100}%` : '0%');
          return (
            <li key={o.name}>
              <button
                type="button"
                className="off__row"
                onClick={() => openAudit({ project: projectKey, assignee: o.name })}
                aria-label={`${o.name}: ${o.verified} of ${judged} photo-checked tickets verified fixed, ${o.broken} still broken. Open in audit`}
              >
                <span className="off__name">{o.name}</span>
                <span className="off__bar" aria-hidden="true">
                  <span className="off__seg off__seg--pass" style={{ width: share(o.verified) }} />
                  <span className="off__seg off__seg--fail" style={{ width: share(o.broken) }} />
                  <span className="off__seg off__seg--review" style={{ width: share(o.review) }} />
                </span>
                <span className="off__rate">{pct(o.verifiedRate)}</span>
                <span className="off__count">
                  {o.verified} of {judged} verified
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
