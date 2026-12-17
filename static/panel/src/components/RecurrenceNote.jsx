import { router } from '@forge/bridge';
import { WarningIcon } from './Icons.jsx';

/** Warns when this work item repeats an earlier one that was closed as fixed (state.recurrenceOf). */
export function RecurrenceNote({ recurrenceOf }) {
  const items = Array.isArray(recurrenceOf) ? recurrenceOf.filter((r) => r?.issueKey) : [];
  if (!items.length) return null;
  const open = (issueKey) => {
    router.open({ target: 'issue', issueKey }).catch(() => {});
  };
  return (
    <div className="gl-recurrence">
      <WarningIcon width={16} height={16} />
      <div>
        <strong>Possible recurrence.</strong> This looks like the same spot as{' '}
        {items.slice(0, 3).map((r, i) => (
          <span key={r.issueKey}>
            {i ? ', ' : ''}
            <button type="button" className="gl-link" onClick={() => open(r.issueKey)}>
              {r.issueKey}
            </button>
          </span>
        ))}
        {items.length > 3 ? ` and ${items.length - 3} more` : ''}, which {items.length > 1 ? 'were' : 'was'} closed as
        fixed.
      </div>
    </div>
  );
}
