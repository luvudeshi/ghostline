import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { openAudit, openIssue } from '../nav.js';

/**
 * Not fixed: the worst Done work items as small after-photo crops with the problem marked (DESIGN_SYSTEM 10c,
 * "worst tiles", 360px and wider). Each tile opens its work item; "Open audit" opens the audit filtered
 * to Not fixed items. The prints sit on a small lightbox plate (BLUELINE_V2 4c.6). The strip is static and the crops fill in as
 * they arrive (one resolver call per tile, so the numbers never wait on photos).
 */
export function Worst({ items, projectKey, days }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(false);
  const [thumbs, setThumbs] = useState({});

  // Below 360px the strip is display:none (the sentence carries it): don't fetch photos nobody sees.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const check = () => el.getBoundingClientRect().width > 0 && setShown(true);
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Refreshes hand over a new array with the same keys: keep the crops already loaded.
  const keys = items.map((it) => it.issueKey).join(',');
  useEffect(() => {
    if (!shown) return undefined;
    let live = true;
    for (const it of items) {
      if (!it.hasPhoto) {
        setThumbs((t) => ({ ...t, [it.issueKey]: { state: 'none' } }));
        continue;
      }
      api
        .getWorstThumb(projectKey, it.issueKey)
        .then((r) => live && setThumbs((t) => ({ ...t, [it.issueKey]: r?.thumb ? { state: 'ok', ...r.thumb } : { state: 'none' } })))
        .catch(() => live && setThumbs((t) => ({ ...t, [it.issueKey]: { state: 'none' } })));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, keys, projectKey]);

  return (
    <section ref={ref} className="worst" aria-labelledby="worst-title">
      <div className="worst__head">
        <h3 id="worst-title" className="sub">
          Not fixed
        </h3>
        <button type="button" className="link worst__all" onClick={() => openAudit({ project: projectKey, status: 'broken', days })}>
          Open audit
        </button>
      </div>
      <ol className="worst__list">
        {items.map((it) => (
          <li key={it.issueKey}>
            <Tile item={it} thumb={thumbs[it.issueKey]} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function doneAgo(days) {
  if (days == null) return null;
  if (days === 0) return 'Done today';
  return `Done ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function Tile({ item, thumb }) {
  const when = doneAgo(item.doneDaysAgo);
  const extra = item.detail && item.detail !== item.reason ? item.detail : null;
  // The accessible name is the visible caption plus hidden context, so it always contains what is on screen.
  return (
    <button type="button" className="worst__tile" onClick={() => openIssue(item.issueKey)} title={item.summary || undefined}>
      <span className={`worst__photo ${thumb?.state === 'none' ? 'is-empty' : ''} ${!thumb ? 'is-pending' : ''}`} aria-hidden="true">
        {thumb?.state === 'ok' && (
          <>
            <img src={thumb.dataUrl} width={thumb.width} height={thumb.height} alt="" draggable="false" />
            {thumb.box && <Brackets box={thumb.box} width={thumb.width} height={thumb.height} tone={thumb.mark === 'still-visible' ? 'fail' : 'ghost'} />}
            <ReasonTag reason={item.reason} />
          </>
        )}
        {thumb?.state === 'none' && <span className="worst__nophoto">No after photo</span>}
      </span>
      <span className="worst__key">{item.issueKey}</span>
      {item.summary && <span className="sr-only">, {item.summary}.</span>}{' '}
      {/* "Problem still visible" repeats the section title and the brackets on the print: keep it for screen readers
          only, so the caption follows the audit wall's grammar (key, then when). Other reasons stay visible. */}
      <span className={/^problem still visible\.?$/i.test(String(item.reason || '').trim()) ? 'sr-only' : 'worst__reason'}>{item.reason}</span>
      {extra && <span className="sr-only">: {extra}</span>}{' '}
      {when && <span className="worst__when">{when}</span>}
      <span className="sr-only">. Open work item</span>
    </button>
  );
}

/**
 * Callout tags for reasons the brackets can't show (BLUELINE_V2 2.2): a reused photo, the before photo sent again,
 * or a photo taken before the report. The words are the shared photo-check labels (the audit page's, see
 * test/flag-labels.consistency.test.js). Top-left, never over the bottom 12% where cameras burn in their timestamp.
 * "Problem still visible" has no tag: the brackets already say it. Hidden on tiles under 160px.
 */
const REASON_TAGS = [
  { kind: 'reused', test: /reused/i, label: 'Reused photo' },
  { kind: 'same', test: /^same photo\b/i, label: 'Same photo' },
  { kind: 'time', test: /before the report|capture time|clock/i, label: 'Taken before the report' },
];

function ReasonTag({ reason }) {
  const text = String(reason || '').trim();
  const tag = REASON_TAGS.find((t) => t.test.test(text));
  if (!tag) return null;
  return (
    <span className="tag">
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
        {tag.kind === 'reused' && (
          <>
            <rect x="4.25" y="1.75" width="10" height="8" />
            <path d="M1.75 5.25v9h10" />
          </>
        )}
        {tag.kind === 'same' && (
          <>
            <rect x="1.75" y="3.75" width="5" height="8.5" />
            <rect x="9.25" y="3.75" width="5" height="8.5" />
            <path d="M1.75 9.5l2.5-2 2.5 2M9.25 9.5l2.5-2 2.5 2" />
          </>
        )}
        {tag.kind === 'time' && (
          <>
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 4.5V8l2.5 1.5" />
          </>
        )}
      </svg>
      {tag.label}
    </span>
  );
}

/**
 * Four corner brackets around the region (DESIGN_SYSTEM 7: drafted marks, never a filled box). viewBox is the
 * thumbnail's pixel space; strokes don't scale. Their weight follows the rendered tile (BLUELINE_V2 2.2, set in CSS):
 * 2px over a 4px halo from 160px wide, 1.5px over 3px below that.
 */
function Brackets({ box, width, height, tone }) {
  // Keep the strokes inside the photo when the region touches its edge.
  const e = 4;
  const x1 = Math.max(e, box.x1 * width);
  const y1 = Math.max(e, box.y1 * height);
  const x2 = Math.min(width - e, box.x2 * width);
  const y2 = Math.min(height - e, box.y2 * height);
  // The 240px crop is drawn at roughly half size: arms of 14 to 36 crop pixels read as 8 to 20 screen pixels.
  const arm = Math.max(14, Math.min(36, Math.min(x2 - x1, y2 - y1) * 0.18));
  const d = [
    `M${x1} ${y1 + arm}V${y1}H${x1 + arm}`,
    `M${x2 - arm} ${y1}H${x2}V${y1 + arm}`,
    `M${x2} ${y2 - arm}V${y2}H${x2 - arm}`,
    `M${x1 + arm} ${y2}H${x1}V${y2 - arm}`,
  ].join('');
  return (
    <svg className={`worst__marks worst__marks--${tone}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice">
      <path d={d} className="worst__halo" />
      <path d={d} className="worst__ink" />
    </svg>
  );
}
