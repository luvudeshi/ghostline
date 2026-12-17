import { RefreshIcon, SpinnerIcon } from './Icons.jsx';
import { Lozenge } from './ui.jsx';
import { TERMINAL_STATUSES, statusMeta, timeAgo } from '../lib/status.js';

/** One sentence that says what happens next. Terminal states leave it to the verdict banner. */
const NEXT = {
  none: 'Attach a photo of the problem to this work item to start.',
  analysing: 'Finding the reported problem in the before photo.',
  baselined: 'Capture an after photo once the repair is done.',
  verifying: 'Comparing the after photo with the before photo.',
};

/**
 * Status line. No panel title: Jira already shows the app name above the panel.
 */
export function Header({ status, refreshing, onRefresh, subtitle, checkedAt }) {
  const meta = status ? statusMeta(status) : null;
  const checked = checkedAt && TERMINAL_STATUSES.includes(status) ? timeAgo(checkedAt) : '';
  const sentence = subtitle ?? NEXT[status] ?? (checked ? `Checked ${checked}` : null);
  return (
    <header className="gl-status">
      {meta ? (
        <Lozenge tone={meta.tone} bold={['success', 'danger', 'warning'].includes(meta.tone)}>
          {meta.label}
        </Lozenge>
      ) : null}
      {sentence ? <span className="gl-status-text">{sentence}</span> : <span className="gl-status-text" />}
      {onRefresh ? (
        <button
          type="button"
          className="gl-icon-btn gl-status-refresh"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={refreshing ? 'Refreshing' : 'Refresh'}
          title="Refresh"
        >
          {refreshing ? <SpinnerIcon size={16} /> : <RefreshIcon size={16} />}
        </button>
      ) : null}
    </header>
  );
}
