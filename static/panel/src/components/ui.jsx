import { CrossIcon, InfoIcon, SpinnerIcon, WarningIcon, CheckIcon } from './Icons.jsx';

export function Lozenge({ tone = 'neutral', children, bold = false }) {
  return <span className={`gl-lozenge gl-tone-${tone}${bold ? ' gl-lozenge-bold' : ''}`}>{children}</span>;
}

export function Chip({ tone = 'neutral', icon, children, title }) {
  return (
    <span className={`gl-chip gl-tone-${tone}`} title={title}>
      {icon}
      <span>{children}</span>
    </span>
  );
}

export function Button({ appearance = 'default', loading = false, icon, children, className = '', ...rest }) {
  return (
    <button
      type="button"
      className={`gl-btn gl-btn-${appearance} ${className}`}
      disabled={loading || rest.disabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <SpinnerIcon size={14} /> : icon}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

const BANNER_ICON = {
  danger: <CrossIcon width={14} height={14} />,
  warning: <WarningIcon width={16} height={16} />,
  success: <CheckIcon width={14} height={14} />,
  info: <InfoIcon width={16} height={16} />,
};

/** Inline message banner. Never blocks the rest of the panel. */
export function Banner({ tone = 'info', title, children, action, onDismiss }) {
  return (
    <div className={`gl-banner gl-tone-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="gl-banner-icon">{BANNER_ICON[tone] || BANNER_ICON.info}</span>
      <div className="gl-banner-body">
        {title ? <strong>{title}</strong> : null}
        {children ? <div>{children}</div> : null}
      </div>
      {action}
      {onDismiss ? (
        <button type="button" className="gl-icon-btn" aria-label="Dismiss" onClick={onDismiss}>
          <CrossIcon width={12} height={12} />
        </button>
      ) : null}
    </div>
  );
}

export function Skeleton({ aspect = 4 / 3, label }) {
  return (
    <div className="gl-skeleton" style={{ aspectRatio: aspect }}>
      <SpinnerIcon size={18} />
      {label ? <span>{label}</span> : null}
    </div>
  );
}

/** Confidence as a thin bar + number. */
export function ConfidenceBar({ value, tone = 'neutral' }) {
  const v = Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : null;
  return (
    <div className="gl-confidence" aria-label={v == null ? 'Confidence unknown' : `Confidence ${Math.round(v)} percent`}>
      <div className="gl-confidence-track">
        <div className={`gl-confidence-fill gl-fill-${tone}`} style={{ width: `${v ?? 0}%` }} />
      </div>
      <span className="gl-confidence-num">{v == null ? '–' : `${Math.round(v)}%`}</span>
    </div>
  );
}
