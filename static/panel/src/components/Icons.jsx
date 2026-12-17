/** Small inline SVG icon set (no icon font / external assets; Forge CSP friendly). */

const base = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, focusable: 'false' };
const stroke = { stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' };

export function GhostIcon({ size = 20, className }) {
  return (
    <svg {...base} width={size} height={size} className={className}>
      <path
        d="M12 2.5c-4.4 0-7.5 3.3-7.5 7.6v10.4c0 .6.7.9 1.1.5l1.6-1.4c.3-.3.8-.3 1.1 0l1.5 1.4c.3.3.8.3 1.1 0l1.5-1.4c.3-.3.8-.3 1.1 0l1.5 1.4c.3.3.8.3 1.1 0l1.5-1.4c.3-.3.8-.3 1.1 0l.2.2V10.1C19.5 5.8 16.4 2.5 12 2.5Z"
        fill="currentColor"
        opacity="0.18"
      />
      <path
        d="M12 2.5c-4.4 0-7.5 3.3-7.5 7.6v10.4c0 .6.7.9 1.1.5l1.6-1.4c.3-.3.8-.3 1.1 0l1.5 1.4c.3.3.8.3 1.1 0l1.5-1.4c.3-.3.8-.3 1.1 0l1.5 1.4c.3.3.8.3 1.1 0l1.5-1.4c.3-.3.8-.3 1.1 0l.6.5c.4.4 1.1.1 1.1-.5V10.1C19.5 5.8 16.4 2.5 12 2.5Z"
        {...stroke}
        strokeWidth={1.6}
      />
      <circle cx="9.3" cy="10" r="1.3" fill="currentColor" />
      <circle cx="14.7" cy="10" r="1.3" fill="currentColor" />
    </svg>
  );
}

export function CameraIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" {...stroke} />
      <circle cx="12" cy="13" r="3.5" {...stroke} />
    </svg>
  );
}

export function CheckIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" {...stroke} strokeWidth={2.4} />
    </svg>
  );
}

export function CrossIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" {...stroke} strokeWidth={2.4} />
    </svg>
  );
}

export function QuestionIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M9.2 9a2.9 2.9 0 0 1 5.6 1c0 2-2.8 2.5-2.8 4.3" {...stroke} strokeWidth={2.2} />
      <circle cx="12" cy="18" r="1.2" fill="currentColor" />
    </svg>
  );
}

export function WarningIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" {...stroke} />
      <path d="M12 10v4" {...stroke} />
      <circle cx="12" cy="17" r="1" fill="currentColor" />
    </svg>
  );
}

export function InfoIcon(props) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="9" {...stroke} />
      <path d="M12 11v5" {...stroke} />
      <circle cx="12" cy="8" r="1" fill="currentColor" />
    </svg>
  );
}

export function RefreshIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" {...stroke} />
      <path d="M4 4v4h4" {...stroke} />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" {...stroke} />
      <path d="M20 20v-4h-4" {...stroke} />
    </svg>
  );
}

export function UploadIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M12 16V4M7 9l5-5 5 5" {...stroke} />
      <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" {...stroke} />
    </svg>
  );
}

export function SwitchCameraIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" {...stroke} />
      <path d="M9 13a3 3 0 0 1 5.2-2M15 13a3 3 0 0 1-5.2 2" {...stroke} />
      <path d="M14.5 9.5v1.7h-1.7M9.5 16.5v-1.7h1.7" {...stroke} />
    </svg>
  );
}

export function ImageIcon(props) {
  return (
    <svg {...base} {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" {...stroke} />
      <circle cx="9" cy="10" r="1.8" {...stroke} />
      <path d="m4 18 5.5-5 4 3.5 2.5-2 4 3.5" {...stroke} />
    </svg>
  );
}

export function ShieldIcon(props) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3 5 6v5.5c0 4.3 3 8 7 9.5 4-1.5 7-5.2 7-9.5V6l-7-3Z" {...stroke} />
      <path d="m9 12 2 2 4-4" {...stroke} />
    </svg>
  );
}

export function SpinnerIcon({ size = 16, className = '' }) {
  return (
    <svg {...base} width={size} height={size} className={`gl-spin ${className}`}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
