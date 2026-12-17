import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { openAudit, openIssue } from '../nav.js';

/**
 * Still broken: the worst Done work items as small after-photo crops with the problem marked (DESIGN_SYSTEM 10c,
 * "worst tiles", 360px and wider). Each tile opens its work item; "See all in the audit" opens the audit filtered
 * to still-broken items. The strip is static: it fades in once the drop has finished, and the crops fill in as
 * they arrive (one resolver call per tile, so the numbers never wait on photos).
 */
export function Worst({ items, projectKey }) {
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
          Still broken
        </h3>
        <button type="button" className="link worst__all" onClick={() => openAudit({ project: projectKey, status: 'broken' })}>
          See all in the audit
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
  const label = [`${item.issueKey}${item.summary ? `, ${item.summary}` : ''}`, item.detail || item.reason, when].filter(Boolean).join('. ');
  return (
    <button type="button" className="worst__tile" onClick={() => openIssue(item.issueKey)} aria-label={`${label}. Open work item`} title={item.summary || undefined}>
      <span className={`worst__photo ${thumb?.state === 'none' ? 'is-empty' : ''}`} aria-hidden="true">
        {thumb?.state === 'ok' && (
          <>
            <img src={thumb.dataUrl} width={thumb.width} height={thumb.height} alt="" draggable="false" />
            {thumb.box && <Brackets box={thumb.box} width={thumb.width} height={thumb.height} tone={thumb.mark === 'still-visible' ? 'fail' : 'ghost'} />}
          </>
        )}
        {thumb?.state === 'none' && <span className="worst__nophoto">No after photo</span>}
      </span>
      <span className="worst__key">{item.issueKey}</span>
      <span className="worst__reason">{item.reason}</span>
      {when && <span className="worst__when">{when}</span>}
    </button>
  );
}

/**
 * Four corner brackets around the region (DESIGN_SYSTEM 7: drafted marks, never a filled box). viewBox is the
 * thumbnail's pixel space; strokes don't scale, so they stay 2px over a 4px halo at any tile width.
 */
function Brackets({ box, width, height, tone }) {
  // Keep the strokes inside the photo when the region touches its edge.
  const e = 2;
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
