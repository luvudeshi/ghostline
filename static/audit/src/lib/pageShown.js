/**
 * Calls `cb` when the page becomes visible again (the user comes back to this browser tab, for example after
 * verifying a fix in a work item that opened in a new tab). At most once per `minGapMs`, so quick tab flips do
 * not fire a burst of reloads. Returns the function that removes the listener.
 */
export const PAGE_SHOWN_GAP_MS = 3000;

export function onPageShown(doc, cb, { minGapMs = PAGE_SHOWN_GAP_MS, now = () => Date.now() } = {}) {
  if (!doc || typeof doc.addEventListener !== 'function') return () => {};
  let last = -Infinity;
  const handler = () => {
    if (doc.visibilityState !== 'visible') return;
    const t = now();
    if (t - last < minGapMs) return;
    last = t;
    cb();
  };
  doc.addEventListener('visibilitychange', handler);
  return () => doc.removeEventListener('visibilitychange', handler);
}
