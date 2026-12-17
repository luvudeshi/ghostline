import { GhostIcon, RefreshIcon, SpinnerIcon } from './Icons.jsx';
import { Lozenge } from './ui.jsx';
import { statusMeta } from '../lib/status.js';

export function Header({ status, refreshing, onRefresh, subtitle }) {
  const meta = status ? statusMeta(status) : null;
  return (
    <header className="gl-header">
      <div className="gl-brand">
        <span className="gl-brand-mark">
          <GhostIcon size={20} />
        </span>
        <div className="gl-brand-text">
          <span className="gl-brand-name">Ghostline</span>
          <span className="gl-brand-sub">{subtitle || 'Proof of fix'}</span>
        </div>
      </div>
      <div className="gl-header-right">
        {meta ? (
          <Lozenge tone={meta.tone} bold={['success', 'danger'].includes(meta.tone)}>
            {meta.label}
          </Lozenge>
        ) : null}
        {onRefresh ? (
          <button
            type="button"
            className="gl-icon-btn"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Refresh"
            title="Refresh"
          >
            {refreshing ? <SpinnerIcon size={14} /> : <RefreshIcon width={14} height={14} />}
          </button>
        ) : null}
      </div>
    </header>
  );
}
