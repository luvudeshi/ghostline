import React from 'react';

/**
 * Ghostline wordmark glyph (BLUELINE_V2 3.2): two offset frames on a 20px grid, the back one in blueline ink and the
 * front one in currentColor. Same path data as the audit and admin glyph. The v1 check-in-a-frame read as a checkbox.
 */
export function GhostMark({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" className="ghost-mark">
      <rect x="2" y="2" width="11" height="11" className="ghost-mark__before" strokeWidth="1.5" />
      <rect x="7" y="7" width="11" height="11" className="ghost-mark__after" strokeWidth="1.5" />
    </svg>
  );
}
