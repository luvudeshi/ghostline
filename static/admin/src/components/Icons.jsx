import React from 'react';

/*
 * Ghostline icon set for the settings page (docs/design/DESIGN_SYSTEM.md, section 6).
 * 16px grid, 1.5px stroke, currentColor, square caps, miter joins. Verdict glyphs are shape-coded:
 * circle = verified / done, square = not fixed / to do, diamond = needs review / warning,
 * dotted circle = checking, hollow circle with a dash = not checked (manual).
 */

const base = { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: 'false' };

/** Shape-coded state glyph. tone: pass | fail | review | pending | idle */
export function Glyph({ tone, className = '', style }) {
  const cls = `glyph glyph--${tone} ${className}`;
  if (tone === 'pass') {
    return (
      <svg {...base} className={cls} style={style}>
        <circle cx="8" cy="8" r="6.25" className="glyph__shape" />
        <path d="M5.2 8.2l1.9 1.9 3.8-4" className="glyph__mark" />
      </svg>
    );
  }
  if (tone === 'fail') {
    return (
      <svg {...base} className={cls} style={style}>
        <rect x="2.25" y="2.25" width="11.5" height="11.5" className="glyph__shape" />
        <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" className="glyph__mark" />
      </svg>
    );
  }
  if (tone === 'review') {
    return (
      <svg {...base} className={cls} style={style}>
        <path d="M8 1.4L14.6 8 8 14.6 1.4 8z" className="glyph__shape" />
        <path d="M6.6 6.6a1.45 1.45 0 1 1 2.1 1.3c-.45.25-.7.5-.7 1v.3" className="glyph__mark" />
        <rect x="7.3" y="10.2" width="1.4" height="1.4" className="glyph__dot" />
      </svg>
    );
  }
  if (tone === 'todo') {
    return (
      <svg {...base} className={cls} style={style}>
        <circle cx="8" cy="8" r="6.25" className="glyph__shape" />
      </svg>
    );
  }
  if (tone === 'pending') {
    return (
      <svg {...base} className={cls} style={style}>
        <circle cx="8" cy="8" r="6" className="glyph__trace" pathLength="24" />
      </svg>
    );
  }
  return (
    <svg {...base} className={cls} style={style}>
      <circle cx="8" cy="8" r="6.25" className="glyph__shape" />
      <path d="M5.5 8h5" className="glyph__mark" />
    </svg>
  );
}

/** Done blocked. */
export function LockIcon() {
  return (
    <svg {...base} className="icon">
      <rect x="3" y="7.25" width="10" height="6.75" />
      <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" />
    </svg>
  );
}

/** Done allowed. */
export function OpenLockIcon() {
  return (
    <svg {...base} className="icon">
      <rect x="3" y="7.25" width="10" height="6.75" />
      <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.3-1" />
    </svg>
  );
}

/** Opens a Jira or Atlassian page in a new tab: a box with an arrow leaving it. */
export function ExternalIcon() {
  return (
    <svg {...base} className="icon icon--sm">
      <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5" />
      <path d="M11.5 9.5v4h-9v-9h4" />
    </svg>
  );
}

/**
 * Ghostline wordmark glyph: two offset frames, the back one in blueline (the before photo), the front
 * one in ink (the after photo lined up over it). Same path data as the audit page and the gadget.
 */
export function GhostMark({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" className="ghost-glyph">
      <rect x="2" y="2" width="11" height="11" className="ghost-glyph__before" strokeWidth="1.5" />
      <rect x="7" y="7" width="11" height="11" className="ghost-glyph__after" strokeWidth="1.5" />
    </svg>
  );
}
