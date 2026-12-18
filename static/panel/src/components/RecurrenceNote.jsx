import { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { LoopIcon } from './Icons.jsx';
import { Photo } from './Photo.jsx';
import { formatDay } from './format.js';
import { cameBackText, canShowStrip, closestFirst, earlierRule } from '../lib/recurrence.js';

function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => {});
}

// The earlier work item doesn't change while the panel is open: one lookup per key, shared by the
// baseline view and the verdict card. Failures are not kept, so a later mount tries again.
const lookups = new Map();
function lookupEarlier(issueKey) {
  if (!lookups.has(issueKey)) {
    const p = api.getRecurrence(issueKey);
    p.catch(() => lookups.delete(issueKey));
    lookups.set(issueKey, p);
  }
  return lookups.get(issueKey);
}

/** The earlier work item behind the closest match, or null while loading, when hidden and on any error. */
function useEarlier(issueKey) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    setInfo(null);
    if (!issueKey) return undefined;
    let alive = true;
    lookupEarlier(issueKey).then(
      (res) => alive && setInfo(res || null),
      () => alive && setInfo(null),
    );
    return () => {
      alive = false;
    };
  }, [issueKey]);
  return info;
}

/** The plain sentence: always shown, and all there is when the earlier work item can't be shown. */
function RecurrenceText({ items }) {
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
            <button type="button" className="gl-link" onClick={() => openIssue(r.issueKey)}>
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

/**
 * Two prints on one sheet, oldest first: the after photo that closed the earlier work item, a redline with
 * the loop glyph and how long the fix held, then this work item's before photo.
 */
function CameBackStrip({ earlier, beforeId }) {
  const closedOn = formatDay(earlier.resolvedAt);
  const reportedOn = formatDay(earlier.reportedAt);
  const gap = cameBackText(earlier.resolvedAt, earlier.reportedAt);
  return (
    <div className="gl-cameback-strip" role="group" aria-label={`${earlier.issueKey} was closed as fixed, then this ${gap}`}>
      <Photo
        className="gl-cameback-print"
        src={earlier.afterThumb.dataUrl}
        role="after"
        rule={earlierRule(earlier.verdictStatus)}
        maxHeight={180}
        alt={`After photo on ${earlier.issueKey}, when it was closed as fixed`}
        caption={
          <>
            <button type="button" className="gl-link gl-caption-role" onClick={() => openIssue(earlier.issueKey)}>
              {earlier.issueKey}
            </button>
            , closed as fixed{closedOn ? ` ${closedOn}` : ''}
            {earlier.assignee ? `, ${earlier.assignee}` : ''}
          </>
        }
      />
      <div className="gl-cameback-link">
        <span className="gl-cameback-glyph" aria-hidden="true">
          <LoopIcon />
        </span>
        <span className="gl-cameback-gap">{gap}</span>
      </div>
      <Photo
        className="gl-cameback-print"
        attachmentId={beforeId}
        role="before"
        maxHeight={180}
        alt="Before photo on this work item, reported again"
        caption={
          <>
            <span className="gl-caption-role">Reported again</span>
            {reportedOn ? `, ${reportedOn}` : ''}
          </>
        }
      />
    </div>
  );
}

/**
 * "Came back": this work item repeats an earlier one that was closed as fixed (state.recurrenceOf).
 * The sentence names every match; under it, the closest match is shown as a two-print strip (the earlier
 * after photo next to this item's before photo). If the earlier work item is hidden from this user, has no
 * photo, or the lookup fails, only the sentence shows: never an error.
 */
export function RecurrenceNote({ recurrenceOf, beforeId = null }) {
  const items = closestFirst(recurrenceOf);
  const earlier = useEarlier(beforeId ? items[0]?.issueKey : null);
  if (!items.length) return null;
  return (
    <div className="gl-cameback">
      <RecurrenceText items={items} />
      {beforeId && canShowStrip(earlier) ? <CameBackStrip earlier={earlier} beforeId={beforeId} /> : null}
    </div>
  );
}
