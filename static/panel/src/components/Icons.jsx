/**
 * Ghostline icon set (design system section 6): drafted, not friendly. 16px grid, 1.5px stroke,
 * currentColor, square caps, miter joins. Outlines only, except the verdict glyph shapes.
 * Inline SVG only: no icon font, no external assets (Forge CSP).
 */

const base = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: 'false' };
const ink = { stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'square', strokeLinejoin: 'miter' };

function sized(props, fallback = 16) {
  const { size, width, height, ...rest } = props || {};
  return { width: width ?? size ?? fallback, height: height ?? size ?? fallback, ...rest };
}

/** Two offset frames: the back one is the blueline ghost. */
export function GhostIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="1.75" y="1.75" width="9" height="7.5" stroke="var(--gl-blueline, currentColor)" strokeWidth="1.5" strokeDasharray="2 1.5" />
      <rect x="5.25" y="6.75" width="9" height="7.5" {...ink} />
    </svg>
  );
}

/**
 * The Ghostline mark, shared by all four apps: two offset squares, the back one in blueline. Solid strokes (the
 * dashed GhostIcon breaks up at wordmark size); GhostIcon stays the ghost overlay's tool icon.
 */
export function GhostMark({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" className="gl-ghost-mark">
      <rect x="2" y="2" width="11" height="11" stroke="var(--gl-blueline, currentColor)" strokeWidth="1.5" />
      <rect x="7" y="7" width="11" height="11" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function CameraIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M1.75 4.75h3l1.25-2h4l1.25 2h3v8.5H1.75z" {...ink} />
      <circle cx="8" cy="8.75" r="2.5" {...ink} />
    </svg>
  );
}

/** Shutter: a circle in a ring. */
export function ShutterIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <circle cx="8" cy="8" r="6.25" {...ink} />
      <circle cx="8" cy="8" r="3.5" fill="currentColor" />
    </svg>
  );
}

export function CheckIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M3 8.5l3 3 7-7" {...ink} strokeWidth="1.75" />
    </svg>
  );
}

export function CrossIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" {...ink} />
    </svg>
  );
}

export function QuestionIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M5.75 5.75a2.25 2.25 0 1 1 3.4 1.9c-.7.45-1.15.9-1.15 1.85" {...ink} />
      <rect x="7.25" y="11" width="1.5" height="1.5" fill="currentColor" />
    </svg>
  );
}

export function WarningIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M8 1.75l6.5 12.5h-13z" {...ink} />
      <path d="M8 6.5v3.5" {...ink} />
      <rect x="7.25" y="11.25" width="1.5" height="1.5" fill="currentColor" />
    </svg>
  );
}

export function InfoIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <circle cx="8" cy="8" r="6.25" {...ink} />
      <path d="M8 7v4.5" {...ink} />
      <rect x="7.25" y="4.25" width="1.5" height="1.5" fill="currentColor" />
    </svg>
  );
}

export function RefreshIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M13.25 7A5.25 5.25 0 0 0 3.6 4.9" {...ink} />
      <path d="M3 2v3.25h3.25" {...ink} />
      <path d="M2.75 9a5.25 5.25 0 0 0 9.65 2.1" {...ink} />
      <path d="M13 14v-3.25H9.75" {...ink} />
    </svg>
  );
}

export function UploadIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M8 10.5V2.5M4.75 5.5L8 2.25l3.25 3.25" {...ink} />
      <path d="M2.25 10.25v3.5h11.5v-3.5" {...ink} />
    </svg>
  );
}

export function SwitchCameraIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M1.75 4.75h3l1.25-2h4l1.25 2h3v8.5H1.75z" {...ink} />
      <path d="M5.5 9a2.5 2.5 0 0 1 4.3-1.75M10.5 9a2.5 2.5 0 0 1-4.3 1.75" {...ink} />
    </svg>
  );
}

/** Photo: a mountain frame. */
export function ImageIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" {...ink} />
      <path d="M1.75 11.5l4-4 3 3 2-2 3.5 3.5" {...ink} />
    </svg>
  );
}

/** Edges: a contour line. */
export function EdgesIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M1.5 11.5l3-4 2.5 2.5 3-6 4.5 7.5" {...ink} />
      <path d="M1.5 14.25h13" {...ink} strokeDasharray="1.5 1.5" />
    </svg>
  );
}

/** Registration target: circle and crosshair. */
export function TargetIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <circle cx="8" cy="8" r="4.25" {...ink} />
      <path d="M8 1v14M1 8h14" {...ink} />
    </svg>
  );
}

/** Wipe: a split rectangle with a handle. */
export function WipeIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" {...ink} />
      <path d="M8 1v14" {...ink} />
      <rect x="6.5" y="6.5" width="3" height="3" fill="currentColor" />
    </svg>
  );
}

/** Close-up: a loupe. */
export function LoupeIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <circle cx="6.75" cy="6.75" r="4.5" {...ink} />
      <path d="M10.25 10.25l4 4" {...ink} />
    </svg>
  );
}

/** Lock: Done is blocked. */
export function LockIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="2.75" y="7.25" width="10.5" height="7" {...ink} />
      <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" {...ink} />
    </svg>
  );
}

/** Unlocked: Done is allowed. */
export function UnlockIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="2.75" y="7.25" width="10.5" height="7" {...ink} />
      <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.3-1" {...ink} />
    </svg>
  );
}

/** Came back: a loop arrow. */
export function LoopIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M12.5 9.5A4.75 4.75 0 1 1 11 4.6" {...ink} />
      <path d="M11.5 1.75v3.25H8.25" {...ink} />
    </svg>
  );
}

/** Reused photo: two stacked frames. */
export function StackIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <rect x="4.25" y="1.75" width="10" height="8" {...ink} />
      <path d="M1.75 5.25v9h10" {...ink} />
    </svg>
  );
}

/** Open in Jira: a box with an arrow. */
export function OpenIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M7 2.75H2.75v10.5h10.5V9" {...ink} />
      <path d="M9.5 2.25h4.25V6.5M13.5 2.5L7.5 8.5" {...ink} />
    </svg>
  );
}

/** Kept for older imports; Ghostline uses glyph shapes, not shields. */
export function ShieldIcon(props) {
  return <TargetIcon {...props} />;
}

/** Pending: a dotted circle being traced (the only spinner-like motion; static under reduced motion). */
export function SpinnerIcon(props) {
  const { className = '', ...rest } = props || {};
  return (
    <svg {...base} {...sized(rest)} className={`gl-tracing ${className}`}>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.5 2.2" />
      <circle className="gl-tracing-arc" cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" pathLength="100" strokeDasharray="22 78" />
    </svg>
  );
}

/**
 * Verdict glyphs, shape-coded so they survive grayscale and color-vision differences:
 * pass = circle + check, fail = square + cross, uncertain = diamond + ?, pending = dotted circle,
 * idle = hollow circle + dash. Tint fill with a stroke in the state color.
 */
export function VerdictGlyph({ state = 'idle', size = 16, className = '', title }) {
  const cls = `gl-glyph gl-glyph-${state} ${className}`;
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true };
  const common = { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', focusable: 'false', className: cls, ...a11y };
  if (state === 'pass') {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6.75" className="gl-glyph-shape" strokeWidth="1.5" />
        <path d="M4.9 8.2l2.1 2.1 4.1-4.3" className="gl-glyph-mark" strokeWidth="1.6" strokeLinecap="square" />
      </svg>
    );
  }
  if (state === 'fail') {
    return (
      <svg {...common}>
        <rect x="1.75" y="1.75" width="12.5" height="12.5" className="gl-glyph-shape" strokeWidth="1.5" />
        <path d="M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2" className="gl-glyph-mark" strokeWidth="1.6" strokeLinecap="square" />
      </svg>
    );
  }
  if (state === 'uncertain') {
    return (
      <svg {...common}>
        <path d="M8 1.1L14.9 8 8 14.9 1.1 8z" className="gl-glyph-shape" strokeWidth="1.5" strokeLinejoin="miter" />
        <path d="M6.5 6.4a1.55 1.55 0 1 1 2.3 1.35c-.5.3-.8.6-.8 1.25" className="gl-glyph-mark" strokeWidth="1.4" strokeLinecap="square" />
        <rect x="7.35" y="10.1" width="1.3" height="1.3" className="gl-glyph-dot" />
      </svg>
    );
  }
  if (state === 'waiting') {
    // Waiting on a person, not on Ghostline: the pending circle without the trace, so nothing reads as loading.
    return (
      <svg {...common} className={`gl-glyph gl-glyph-pending gl-glyph-waiting ${className}`}>
        <circle cx="8" cy="8" r="6.25" className="gl-glyph-shape gl-glyph-dotted" strokeWidth="1.5" strokeDasharray="1.6 2.3" />
        <circle cx="8" cy="8" r="1.5" className="gl-glyph-dot" />
      </svg>
    );
  }
  if (state === 'pending') {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6.25" className="gl-glyph-shape gl-glyph-dotted" strokeWidth="1.5" strokeDasharray="1.6 2.3" />
        <circle cx="8" cy="8" r="6.25" className="gl-glyph-trace" strokeWidth="1.5" pathLength="100" strokeDasharray="24 76" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6.25" className="gl-glyph-shape" strokeWidth="1.5" />
      <path d="M5.25 8h5.5" className="gl-glyph-mark" strokeWidth="1.5" />
    </svg>
  );
}

/** Torch (the phone's camera light): a flashlight head with its beam. */
export function TorchIcon(props) {
  return (
    <svg {...base} {...sized(props)}>
      <path d="M5.25 6.25h5.5l-1.25 3v4.5h-3v-4.5z" {...ink} />
      <path d="M8 1.75v1.5M3.5 3.25l1 1M12.5 3.25l-1 1" {...ink} />
    </svg>
  );
}
