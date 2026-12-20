/** Presentation formatting (dates in the user's locale, short form: "Dec 3, 9:14 AM" in en-US). */
export function formatWhen(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * A day without the time, in the user's locale: "Dec 12". The year is added only when it is not the current one
 * ("Dec 12, 2025"). Null for a missing or unusable date.
 */
export function formatDay(iso, now = new Date()) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  try {
    const opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date(now).getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** "Before, Dec 3, 9:14 AM": a role word plus when, comma-joined (never middle dots). */
export function photoCaption(role, iso, extra) {
  return [role, formatWhen(iso), extra].filter(Boolean).join(', ');
}

export function sentenceCase(text) {
  const s = String(text || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
