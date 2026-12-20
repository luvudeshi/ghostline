import { useEffect, useState } from 'react';
import { router } from '@forge/bridge';
import { api } from '../api.js';
import { LoopIcon } from './Icons.jsx';
import { Photo, PhotoPlaceholder } from './Photo.jsx';
import { RepairHistory, useHistory } from './RepairHistory.jsx';
import { formatDay } from './format.js';
import { cameBackText, canShowStrip, closestFirst, earlierRule } from '../lib/recurrence.js';
import { hasHistory, headline, historyKey } from '../lib/repairHistory.js';

function openIssue(issueKey) {
  router.open({ target: 'issue', issueKey }).catch(() => {});
}

// The earlier work item doesn't change while the panel is open: one lookup per key, shared by the
// baseline view and the verdict card. Failures are not kept, so a later mount tries again; answers are,
// so a later mount (the verdict after the baseline view) draws the strip in its first frame.
const lookups = new Map();
const answers = new Map();
function lookupEarlier(issueKey) {
  if (!lookups.has(issueKey)) {
    const p = api.getRecurrence(issueKey);
    p.then(
      (res) => answers.set(issueKey, res || null),
      () => lookups.delete(issueKey),
    );
    lookups.set(issueKey, p);
  }
  return lookups.get(issueKey);
}

/**
 * The earlier work item behind the closest match: `{ pending, info }`. `info` is null when hidden and on
 * any error; `pending` is true until the lookup has answered (the strip keeps its room meanwhile).
 */
function useEarlier(issueKey) {
  const [got, setGot] = useState(() => (answers.has(issueKey) ? { key: issueKey, info: answers.get(issueKey) } : null));
  useEffect(() => {
    if (!issueKey) return undefined;
    if (answers.has(issueKey)) {
      setGot({ key: issueKey, info: answers.get(issueKey) });
      return undefined;
    }
    let alive = true;
    lookupEarlier(issueKey).then(
      (res) => alive && setGot({ key: issueKey, info: res || null }),
      () => alive && setGot({ key: issueKey, info: null }),
    );
    return () => {
      alive = false;
    };
  }, [issueKey]);
  const done = Boolean(got) && got.key === issueKey;
  return { pending: Boolean(issueKey) && !done, info: done ? got.info : null };
}

/**
 * The plain sentence: always shown, and all there is when the earlier work item can't be shown. Once the
 * repair history has answered, it leads with how often this spot has been fixed ("Visit 4 to this spot in
 * 120 days"), the strongest fact on the screen.
 */
function RecurrenceText({ items, visits = null }) {
  return (
    <div className="gl-note gl-note-fail gl-note-recur">
      <span className="gl-note-icon">
        <LoopIcon />
      </span>
      <p>
        <strong>Came back.{visits ? ` ${visits}` : ''}</strong> The before photo matches the spot on{' '}
        {items.slice(0, 3).map((r, i) => {
          // A work item the user can't see (#448) is named in words only: there is nothing to open.
          const link = r.hidden ? (
            <span>{r.issueKey}</span>
          ) : (
            <button type="button" className="gl-link" onClick={() => openIssue(r.issueKey)}>
              {r.issueKey}
            </button>
          );
          // The last key and its comma stay on one line, so no line starts with the comma (375px, #341).
          const last = i === Math.min(items.length, 3) - 1 && items.length <= 3;
          return (
            <span key={r.issueKey}>
              {i ? (last ? ' and ' : ', ') : ''}
              {last ? <span className="gl-nowrap">{link},</span> : link}
            </span>
          );
        })}
        {items.length > 3 ? ` and ${items.length - 3} more,` : ''} which {items.length > 1 ? 'were' : 'was'} closed as
        fixed.
      </p>
    </div>
  );
}

/**
 * The strip's room while the earlier work item is looked up (QA sweep: nothing below the note jumps when
 * the prints arrive). Same sheet, a 4:3 print on each side and the connector; it goes away only when the
 * earlier work item turns out to be hidden or has no photo.
 */
function CameBackStripLoading({ issueKey, beforeId }) {
  return (
    <div className="gl-cameback-strip" role="group" aria-label={`${issueKey}, closed as fixed: loading`} aria-busy="true">
      <figure className="gl-photo gl-cameback-print" style={{ maxWidth: '240px' }}>
        <div className="gl-photo-mat">
          <PhotoPlaceholder aspect={4 / 3} label="Loading photo" maxHeight={180} />
        </div>
        <figcaption className="gl-caption">
          <span className="gl-caption-role">{issueKey}</span>, closed as fixed
        </figcaption>
      </figure>
      <div className="gl-cameback-link">
        <span className="gl-cameback-glyph" aria-hidden="true">
          <LoopIcon />
        </span>
        <span className="gl-cameback-gap">came back</span>
      </div>
      <Photo
        className="gl-cameback-print"
        attachmentId={beforeId}
        role="before"
        maxHeight={180}
        alt="Before photo on this work item, reported again"
        caption={<span className="gl-caption-role">Reported again</span>}
      />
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
 * photo, or the lookup fails, only the sentence shows: never an error. Under the strip (beside it in a wide
 * panel), the repair history of the spot (components/RepairHistory.jsx).
 */
export function RecurrenceNote({ recurrenceOf, beforeId = null }) {
  const items = closestFirst(recurrenceOf);
  const closest = beforeId ? items[0]?.issueKey : null;
  const { pending, info } = useEarlier(closest);
  // The same shared lookup RepairHistory makes below: one request between them.
  const { history } = useHistory(historyKey(items));
  if (!items.length) return null;
  return (
    <div className="gl-cameback">
      {/* The chain (before, came back, reported again) and the ledger: stacked, or side by side from 760px. */}
      <div className="gl-cameback-chain">
        <RecurrenceText items={items} visits={hasHistory(history) ? headline(history) : null} />
        {closest && pending ? <CameBackStripLoading issueKey={closest} beforeId={beforeId} /> : null}
        {closest && !pending && canShowStrip(info) ? <CameBackStrip earlier={info} beforeId={beforeId} /> : null}
      </div>
      <div className="gl-cameback-ledger">
        {/* Every earlier visit to the spot, in the technicians' words, with how long each repair held. */}
        <RepairHistory items={items} />
      </div>
    </div>
  );
}
