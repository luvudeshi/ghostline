import React from 'react';

/**
 * The hero pair drawn as an unfilled blueline print, for every moment before data exists (BLUELINE_V2: blueline is the
 * "not yet" language). Same grid and sizes as the real `.pair`, so nothing moves when data lands. Purely decorative:
 * the surrounding text says what is happening. Illustrative lengths, not data.
 */
export function DraftPair({ dimension = false }) {
  return (
    <div className="draft" aria-hidden="true">
      <div className="pair pair--draft" style={{ '--r': 0.92, '--v': 0.74 }}>
        <div className="pair__row pair__row--reported">
          <span className="pair__label">Closed as Done</span>
          <span className="pair__track">
            <span className="bar bar--reported" />
          </span>
          <span className="pair__value">–</span>
        </div>
        <div className="pair__row pair__row--verified">
          <span className="pair__label">Verified fixed</span>
          <span className="pair__track">
            <span className="bar bar--verified" />
          </span>
          <span className="pair__value pair__value--verified">–</span>
        </div>
        {dimension && (
          <div className="dim">
            <span className="dim__ext dim__ext--from" />
            <span className="dim__ext dim__ext--to" />
            <span className="dim__line" />
            <span className="dim__tick dim__tick--from" />
            <span className="dim__tick dim__tick--to" />
            <span className="dim__label">? points not verified</span>
          </div>
        )}
        <div className="ruler">
          <span className="ruler__ticks" />
          <span className="ruler__lbl" style={{ left: '0%' }}>0</span>
          <span className="ruler__lbl ruler__lbl--mid" style={{ left: '50%' }}>50</span>
          <span className="ruler__lbl ruler__lbl--end" style={{ left: '100%' }}>100%</span>
        </div>
      </div>
    </div>
  );
}
