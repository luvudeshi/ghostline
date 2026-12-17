/** Presentation formatting (dates in the user's locale, short form: "3 Dec 09:14"). */
export function formatWhen(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** "Before, 3 Dec 09:14": a role word plus when, comma-joined (never middle dots). */
export function photoCaption(role, iso, extra) {
  return [role, formatWhen(iso), extra].filter(Boolean).join(', ');
}

export function sentenceCase(text) {
  const s = String(text || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
