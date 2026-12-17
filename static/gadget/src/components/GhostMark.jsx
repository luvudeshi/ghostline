import React from 'react';

/** Ghostline mark: a dashed "before" echo behind the solid, ticked "after". Same as the audit page. */
export function GhostMark({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="ghost-mark">
      <rect x="3" y="7" width="18" height="18" rx="4" className="ghost-mark__before" />
      <rect x="11" y="3" width="18" height="18" rx="4" className="ghost-mark__after" />
      <path d="M15 12.5l3 3 6-6" className="ghost-mark__tick" />
    </svg>
  );
}
