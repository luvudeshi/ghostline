import React from 'react';

/*
 * Ghostline icon set for the audit page. 16px grid, 1.5px stroke, currentColor, square caps, miter joins.
 * Drafted, not friendly. Verdict glyphs are shape-coded so they still read in grayscale:
 *   Verified = circle with a check, Still broken / Not fixed = square with a cross,
 *   Needs review = diamond with a question mark, pending = dotted circle, not checked = hollow circle with a dash.
 */

const base = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'square',
  strokeLinejoin: 'miter',
  'aria-hidden': true,
  focusable: 'false',
};

function Svg({ size = 16, className = '', children, ...rest }) {
  return (
    <svg {...base} width={size} height={size} className={`gl-icon ${className}`} {...rest}>
      {children}
    </svg>
  );
}

/** Verdict glyph. `verdict` is pass | fail | uncertain | pending | skipped. */
export function VerdictGlyph({ verdict, size = 16, className = '' }) {
  const v = verdict || 'skipped';
  return (
    <Svg size={size} className={`glyph glyph--${v} ${className}`}>
      {v === 'pass' && (
        <>
          <circle cx="8" cy="8" r="6.25" className="glyph__shape" />
          <path d="M5.2 8.2l1.9 1.9 3.8-4" />
        </>
      )}
      {v === 'fail' && (
        <>
          <rect x="2" y="2" width="12" height="12" className="glyph__shape" />
          <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" />
        </>
      )}
      {v === 'uncertain' && (
        <>
          <path d="M8 1.4L14.6 8 8 14.6 1.4 8z" className="glyph__shape" />
          <path d="M6.6 6.6c0-.8.6-1.4 1.4-1.4s1.4.6 1.4 1.3c0 1-1.4 1.1-1.4 2.2" strokeLinecap="butt" />
          <path d="M8 10.6v.3" strokeWidth="1.8" />
        </>
      )}
      {v === 'pending' && <circle cx="8" cy="8" r="6" strokeDasharray="1.6 2.1" strokeLinecap="butt" className="glyph__trace" />}
      {v === 'skipped' && (
        <>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M5.5 8h5" />
        </>
      )}
    </Svg>
  );
}

/** The ghost: two offset frames, the back one in blueline. Used in the wordmark only. */
export function GhostGlyph({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" className="ghost-glyph">
      <rect x="2" y="2" width="11" height="11" className="ghost-glyph__before" strokeWidth="1.5" />
      <rect x="7" y="7" width="11" height="11" className="ghost-glyph__after" strokeWidth="1.5" />
    </svg>
  );
}

/** Came back: a loop arrow. */
export function LoopIcon(props) {
  return (
    <Svg {...props}>
      <path d="M12.5 6.5A4.75 4.75 0 1 0 12.7 10" />
      <path d="M13 2.75v4h-4" />
    </Svg>
  );
}

/** Reused photo: two stacked frames. */
export function StackIcon(props) {
  return (
    <Svg {...props}>
      <path d="M4.5 2.5h9v9" />
      <rect x="2.5" y="4.5" width="9" height="9" />
    </Svg>
  );
}

/** Taken before the report: a clock face. */
export function ClockIcon(props) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.5V8l2.5 1.5" />
    </Svg>
  );
}

/** Open in Jira: a box with an arrow leaving it. */
export function OpenIcon(props) {
  return (
    <Svg {...props}>
      <path d="M7 3H3v10h10V9" />
      <path d="M9.5 2.5h4v4M13.25 2.75L7.5 8.5" />
    </Svg>
  );
}

/** Wipe compare: split rectangle with a handle. */
export function WipeIcon(props) {
  return (
    <Svg {...props}>
      <rect x="1.75" y="3" width="12.5" height="10" />
      <path d="M8 1.5v13" />
    </Svg>
  );
}

/** Side by side: two frames. */
export function PairIcon(props) {
  return (
    <Svg {...props}>
      <rect x="1.5" y="4" width="5.5" height="8" />
      <rect x="9" y="4" width="5.5" height="8" />
    </Svg>
  );
}

/** Ghost mode in the compare toolbar: frames on top of each other. */
export function GhostModeIcon(props) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.5" width="9" height="8" strokeDasharray="2 1.5" strokeLinecap="butt" />
      <rect x="5" y="5.5" width="9" height="8" />
    </Svg>
  );
}

/** Registration target: circle and crosshair. The wipe grip. */
export function RegistrationIcon({ size = 16, ...rest }) {
  return (
    <Svg size={size} {...rest}>
      <circle cx="8" cy="8" r="4" />
      <path d="M8 1v4M8 11v4M1 8h4M11 8h4" strokeLinecap="butt" />
    </Svg>
  );
}

export function CloseIcon(props) {
  return (
    <Svg {...props}>
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </Svg>
  );
}

export function SearchIcon(props) {
  return (
    <Svg {...props}>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.25 10.25l3.5 3.5" />
    </Svg>
  );
}

export function RefreshIcon(props) {
  return (
    <Svg {...props}>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M12 1.75v3h-3" />
    </Svg>
  );
}

/** Confluence report: a page with ruled lines. */
export function PageIcon(props) {
  return (
    <Svg {...props}>
      <path d="M3 1.75h6.5l3.5 3.5v9H3z" />
      <path d="M9.25 1.75v3.75H13M5.5 8.5h5M5.5 11h3.5" strokeLinecap="butt" />
    </Svg>
  );
}

/** Sample data: a box of photos. */
export function TrayIcon(props) {
  return (
    <Svg {...props}>
      <path d="M1.75 9.5l2-6h8.5l2 6v4H1.75z" />
      <path d="M1.75 9.5H5.5l1 1.75h3l1-1.75h3.75" />
    </Svg>
  );
}
