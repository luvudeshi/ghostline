import React from 'react';
import { openAudit } from '../nav.js';

/**
 * Where the gap is: assignees with the lowest verified share of their checked Done work items. Counts, not
 * percentages, because each person has few items. Each row opens the audit filtered to that person.
 * The count reads as the audit's gap rows do: plain "6 of 12 verified", then "3 not fixed" in the fail color.
 */
export function Offenders({ offenders, projectKey, days }) {
  return (
    <section className="off" aria-labelledby="off-title">
      <h3 id="off-title" className="sub">
        Where the gap is
      </h3>
      <ol className="off__list">
        {offenders.map((o) => {
          const done = Math.max(o.done || 0, o.judged || 0, 1);
          const w = (k) => `${((o[k] || 0) / done) * 100}%`;
          return (
            <li key={o.name}>
              <button
                type="button"
                className="off__row"
                onClick={() => openAudit({ project: projectKey, assignee: o.name, days })}
              >
                <span className="off__name">{o.name}</span>
                <span className="off__count" data-gl-numeric>
                  {' '}
                  {o.verified} of {o.judged} verified
                  {o.broken > 0 && (
                    <span className="off__fail">
                      <span className="sr-only">, </span>
                      {o.broken} not fixed
                    </span>
                  )}
                </span>
                <span className="sr-only">. Open audit</span>
                <span className="off__bar" aria-hidden="true">
                  <span className="seg seg--verified" style={{ width: w('verified') }} />
                  <span className="seg seg--review" style={{ width: w('review') }} />
                  <span className="seg seg--broken" style={{ width: w('broken') }} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
