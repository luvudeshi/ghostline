import { router } from '@forge/bridge';
import { LoopIcon } from './Icons.jsx';

/** "Came back": this work item repeats an earlier one that was closed as fixed (state.recurrenceOf). */
export function RecurrenceNote({ recurrenceOf }) {
  const items = Array.isArray(recurrenceOf) ? recurrenceOf.filter((r) => r?.issueKey) : [];
  if (!items.length) return null;
  const open = (issueKey) => {
    router.open({ target: 'issue', issueKey }).catch(() => {});
  };
  return (
    <div className="gl-note gl-note-fail gl-note-recur">
      <span className="gl-note-icon">
        <LoopIcon />
      </span>
      <p>
        <strong>Came back.</strong> The before photo matches the spot on{' '}
        {items.slice(0, 3).map((r, i) => (
          <span key={r.issueKey}>
            {i ? (i === Math.min(items.length, 3) - 1 && items.length <= 3 ? ' and ' : ', ') : ''}
            <button type="button" className="gl-link" onClick={() => open(r.issueKey)}>
              {r.issueKey}
            </button>
          </span>
        ))}
        {items.length > 3 ? ` and ${items.length - 3} more` : ''}, which {items.length > 1 ? 'were' : 'was'} closed as
        fixed.
      </p>
    </div>
  );
}
