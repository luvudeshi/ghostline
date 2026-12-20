import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { CloseUp } from './Photo.jsx';
import { handoffScope, recentlyVerified } from '../lib/handoff.js';
import { fitCrop, wholeCrop } from '../lib/closeups.js';

/**
 * One caption for the loading pair, the client close-ups standing in for the stored ones and the stored pair,
 * so it keeps its line count when the crops arrive.
 */
export function comparedCaption(marked) {
  return `Close-up of the reported area, before (left) and after (right), as Ghostline compared it${marked ? ', with what is still wrong marked' : ''}`;
}

/**
 * `pairAspect`: the shape every tile of the pair takes (width / height); `region`: the after crop's region,
 * the loading pair's shape when `pairAspect` is unknown; `marked`: the verdict has a "still wrong" box to show.
 */
export function ComparedCrops({ afterId, verdictKey, vstate, expected = true, pairAspect = null, region = null, marked = false, children }) {
  // undefined = loading, null = none stored, object = the stored crops.
  const ask = Boolean(afterId) && expected;
  const [crops, setCrops] = useState(ask ? undefined : null);
  // Only a verdict that just replaced the verifying screen shows the client close-ups while the stored ones
  // load; an older verdict opened directly keeps the placeholder pair, as before (#94).
  const [handoff] = useState(() => recentlyVerified(handoffScope()));
  const showedFallback = useRef(false);
  const [fadingOut, setFadingOut] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!ask) {
      setCrops(null);
      return undefined;
    }
    setCrops(undefined);
    api
      .getCrops(afterId)
      .then((res) => {
        if (!alive) return;
        const stored = res?.crops?.before?.dataUrl && res?.crops?.after?.dataUrl ? res.crops : null;
        setCrops(stored);
        if (stored && showedFallback.current) setFadingOut(true);
      })
      .catch(() => alive && setCrops(null));
    return () => {
      alive = false;
    };
  }, [afterId, verdictKey, ask]);

  // The client close-ups fade out over the stored ones (both in one grid cell), then leave.
  useEffect(() => {
    if (!fadingOut) return undefined;
    const t = setTimeout(() => setFadingOut(false), 200);
    return () => clearTimeout(t);
  }, [fadingOut]);

  // While the stored crops load, show the client close-ups (the photos are already cached).
  if (crops === undefined && children && handoff) {
    showedFallback.current = true;
    return (
      <div className="gl-compared-wait" aria-busy="true">
        {children}
      </div>
    );
  }
  if (crops === undefined) {
    // The pair's shape is known before the crops arrive; failing that, the after crop's region (stored crops
    // are near-square or portrait, so 3:4 is the closer guess than 1:1).
    const placeholder = pairAspect
      ? { x: 0, y: 0, w: pairAspect, h: 1, box: null }
      : region && region.x2 > region.x1 && region.y2 > region.y1
        ? { x: 0, y: 0, w: region.x2 - region.x1, h: region.y2 - region.y1, box: null }
        : { x: 0, y: 0, w: 3, h: 4, box: null };
    return (
      <figure className="gl-closeups gl-compared" aria-busy="true">
        <div className="gl-closeup-pair">
          <CloseUp image={null} crop={placeholder} role="before" />
          <CloseUp image={null} crop={placeholder} role="after" rule={vstate} />
        </div>
        <figcaption className="gl-caption">{comparedCaption(marked)}</figcaption>
      </figure>
    );
  }
  if (!crops) return children ?? null;
  const aspect = pairAspect || crops.before.width / crops.before.height;
  // A malformed box from the server: the crop trimmed to the pair's shape with no mark, so the two tiles still
  // match; only a malformed crop falls back to the whole stored image, rather than NaN geometry.
  const before = fitCrop(crops.before, crops.reportedBox, aspect) || fitCrop(crops.before, null, aspect) || wholeCrop(crops.before);
  const after = fitCrop(crops.after, crops.remainingDefectBox, aspect) || fitCrop(crops.after, null, aspect) || wholeCrop(crops.after);
  const stored = (
    <figure className={`gl-closeups gl-compared${showedFallback.current ? ' is-swapped' : ''}`}>
      <div className="gl-closeup-pair">
        <CloseUp
          image={crops.before}
          crop={before}
          role="before"
          mark={before?.box ? { kind: 'reported' } : null}
          alt="The before close-up Ghostline compared"
        />
        <CloseUp
          image={crops.after}
          crop={after}
          role="after"
          rule={vstate}
          mark={after?.box ? { kind: 'fail' } : null}
          alt={after?.box ? 'The after close-up Ghostline compared, with what is still wrong marked' : 'The after close-up Ghostline compared'}
        />
      </div>
      <figcaption className="gl-caption">{comparedCaption(Boolean(after?.box))}</figcaption>
    </figure>
  );
  // Once the client close-ups were shown, keep the same wrapper for good: switching the root element when the
  // fade ends would remount the figure and replay its fade-in from blank (#94 review).
  if (!showedFallback.current) return stored;
  return (
    <div className="gl-compared-swap">
      {stored}
      {fadingOut ? (
        <div className="gl-compared-out" aria-hidden="true">
          {children}
        </div>
      ) : null}
    </div>
  );
}
