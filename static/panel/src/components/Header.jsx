import { CameraIcon, GhostMark, RefreshIcon, SpinnerIcon, VerdictGlyph } from './Icons.jsx';
import { toneState } from './ui.jsx';
import { TERMINAL_STATUSES, statusMeta, timeAgo } from '../lib/status.js';

/** One sentence that says what happens next. Terminal states leave it to the review stamp. */
const NEXT = {
  none: 'Attach a photo of the problem to this work item to start.',
  analysing: 'Finding the reported problem in the before photo.',
  unread: 'Read the before photo again to continue.',
  baselined: 'Capture an after photo once the repair is done.',
  verifying: 'Comparing the after photo with the before photo.',
  after_removed: 'Capture a new after photo to close it as verified.',
};

/**
 * The hero band (Blueprint): a deep blueprint field with a cyan measuring grid. It carries the Ghostline mark,
 * the screen name and the one thing to know here: the work item's proof-of-fix state, glyph and word, big.
 */
export function Header({ status, refreshing, onRefresh, subtitle, checkedAt, reviewed = false }) {
  const meta = status ? statusMeta(status) : null;
  const state = meta ? toneState(meta.tone) : 'idle';
  const checked = checkedAt && TERMINAL_STATUSES.includes(status) ? timeAgo(checkedAt) : '';
  const sentence = subtitle ?? NEXT[status] ?? (checked ? `${reviewed ? 'Reviewed' : 'Checked'} ${checked}` : null);
  return (
    <header className={`gl-status gl-band gl-band-${state}`}>
      <div className="gl-band-top">
        <span className="gl-band-brand">
          <GhostMark size={22} />
          <span className="gl-band-name gl-wordmark"><span className="gl-wordmark__word">Ghostline</span></span>
          <span className="gl-band-screen">Proof of fix</span>
        </span>
        {onRefresh ? (
          <button
            type="button"
            className="gl-icon-btn gl-status-refresh"
            // aria-disabled, not disabled: a disabled button drops keyboard focus to the page while it refreshes.
            onClick={refreshing ? undefined : onRefresh}
            aria-disabled={refreshing || undefined}
            aria-label={refreshing ? 'Refreshing' : 'Refresh'}
            title="Refresh"
          >
            {refreshing ? <SpinnerIcon size={16} /> : <RefreshIcon size={16} />}
          </button>
        ) : null}
      </div>
      <div className="gl-band-main">
        {meta ? (
          <span className={`gl-band-verdict gl-state-${state}`}>
            <span className="gl-band-badge" aria-hidden="true">
              {/* Ready for the after photo waits on the user, not on Ghostline: a still camera, not the traced
                  circle that means a check is running. */}
              {status === 'baselined' ? <CameraIcon size={22} /> : <VerdictGlyph state={state} size={22} />}
            </span>
            <span className="gl-band-word">{meta.label}</span>
          </span>
        ) : null}
        <span className="gl-status-text">{sentence || ''}</span>
      </div>
      <span className="gl-band-meter" aria-hidden="true" />
    </header>
  );
}
