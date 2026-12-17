import React, { useState } from 'react';
import { formatPct } from '../lib/report.js';

/**
 * Horizontal stacked bars per assignee / vendor (pure CSS, no chart lib).
 * Each bar = 100% of that person's audited tickets: verified | needs review | still broken.
 * Sorted worst real-fix-rate first. Clicking a row filters the item table to that assignee.
 */
export function AssigneeChart({ rows, selected, onSelect, limit = 8 }) {
  const [showAll, setShowAll] = useState(false);
  if (!rows.length) return <p className="muted">No assignee data yet.</p>;
  const visible = showAll ? rows : rows.slice(0, limit);
  const maxTotal = Math.max(...rows.map((r) => r.total));

  return (
    <div className="achart">
      <div className="achart__legend" aria-hidden="true">
        <span><i className="sw sw--success" /> Verified fixed</span>
        <span><i className="sw sw--warning" /> Needs review</span>
        <span><i className="sw sw--danger" /> Still broken</span>
      </div>
      <ul className="achart__rows">
        {visible.map((r) => {
          const isSel = selected === r.name;
          return (
            <li key={r.name}>
              <button
                type="button"
                className={`achart__row ${isSel ? 'is-selected' : ''}`}
                onClick={() => onSelect?.(isSel ? null : r.name)}
                aria-pressed={isSel}
                title={`${r.name}: ${r.pass} verified, ${r.uncertain} need review, ${r.fail} still broken of ${r.total} audited`}
              >
                <span className="achart__name">{r.name}</span>
                <span className="achart__barwrap">
                  {/* bar width scales with volume so big vendors read as big */}
                  <span className="achart__bar" style={{ width: `${Math.max(18, (r.total / maxTotal) * 100)}%` }}>
                    {r.pass > 0 && <span className="seg-fill seg-fill--success" style={{ flexGrow: r.pass }} />}
                    {r.uncertain > 0 && <span className="seg-fill seg-fill--warning" style={{ flexGrow: r.uncertain }} />}
                    {r.fail > 0 && <span className="seg-fill seg-fill--danger" style={{ flexGrow: r.fail }} />}
                  </span>
                </span>
                <span className="achart__rate">
                  <strong>{formatPct(r.fixRate)}</strong>
                  <small>{r.total} audited</small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > limit && (
        <button type="button" className="btn btn--link" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}
