import React, { useState } from "react";
import { share } from "./copy.js";

/**
 * Where the gap is: one bar per assignee or contractor on a 0 to 100% ruler.
 * The bar's outline is everything they closed as Done (what Jira reports as fixed). Inside it, the solid
 * viridian part is what the photos verify; the ochre stipple needs a reviewer; the redline hatch still shows
 * the problem. Patterns carry the meaning without color. Worst first. Clicking a row filters the list.
 */
export function AssigneeChart({ rows, selected, onSelect, limit = 8 }) {
  const [showAll, setShowAll] = useState(false);
  if (!rows.length)
    return <p className="muted">No assignee has a checked work item yet.</p>;
  const visible = showAll ? rows : rows.slice(0, limit);

  return (
    <div className="gap">
      <p className="gap__legend">
        <span>
          <i className="key key--verified" aria-hidden="true" />
          Verified
        </span>
        <span>
          <i className="key key--review" aria-hidden="true" />
          Needs review
        </span>
        <span>
          <i className="key key--broken" aria-hidden="true" />
          Not fixed
        </span>
        <span>
          <i className="key key--reported" aria-hidden="true" />
          Closed as Done
        </span>
      </p>
      <ul className="gap__rows">
        {visible.map((r, i) => {
          const isSel = selected === r.name;
          const pct = (n) => `${(n / r.total) * 100}%`;
          return (
            <li key={r.name}>
              <button
                type="button"
                className={`gap__row ${isSel ? "is-selected" : ""}`}
                onClick={() => onSelect?.(isSel ? null : r.name)}
                aria-pressed={isSel}
                aria-describedby={`gap-desc-${i}`}
              >
                <span className="gap__name">{r.name}</span>
                <span className="gap__bar" aria-hidden="true">
                  {r.pass > 0 && (
                    <span
                      className="gap__seg gap__seg--verified"
                      style={{ width: pct(r.pass) }}
                    />
                  )}
                  {r.uncertain > 0 && (
                    <span
                      className="gap__seg gap__seg--review"
                      style={{ width: pct(r.uncertain) }}
                    />
                  )}
                  {r.fail > 0 && (
                    <span
                      className="gap__seg gap__seg--broken"
                      style={{ width: pct(r.fail) }}
                    />
                  )}
                </span>
                <span className="gap__value" data-gl-numeric>
                  {`${share(r.pass, r.total)} verified`}
                  <span className={r.fail > 0 ? "gap__sub" : "gap__sub gap__sub--none"}>
                    {`${r.fail} not fixed`}
                  </span>
                </span>
              </button>
              {/* The row's name is its visible text (axe label-content-name-mismatch, #41); the counts are its description. */}
              <span id={`gap-desc-${i}`} className="gl-visually-hidden">
                {`${r.pass} of ${r.total} verified, ${r.uncertain} need review, ${r.fail} not fixed. ${isSel ? "Show everyone" : "Show only their work items"}`}
              </span>
            </li>
          );
        })}
      </ul>
      <Ruler className="gap__ruler" />
      {rows.length > limit && (
        <button
          type="button"
          className="btn btn--link"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

/** 0 to 100% ruler: minor ticks every 10, labels only at 0, 50 and 100. */
export function Ruler({ className = "", labels = ["0", "50", "100%"] }) {
  return (
    <div className={`ruler ${className}`} aria-hidden="true">
      <span className="ruler__ticks" />
      <span className="ruler__labels">
        <span>{labels[0]}</span>
        <span>{labels[1]}</span>
        <span>{labels[2]}</span>
      </span>
    </div>
  );
}
