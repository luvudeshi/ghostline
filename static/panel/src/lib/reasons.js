/**
 * Verdict reasons, split for display. The backend (src/pipeline/verdict.js combine() plus the notes from
 * src/pipeline/analyze.js) writes the combiner's lines first, each ending in a certainty such as
 * "(sure, 93%)", then the model's own words as "Same place? …", "Fixed? …" and "Matches the comment? …".
 * Rovo, the audit and the report read `reasons` as they are; the panel shows them so that:
 *  - the stamp's sentence (the lead) is the model's own observation, without a number in it (§11 rule 5);
 *  - "Why" never repeats the lead or a line that only restates a punch-list answer.
 */
const NOTE_RE = /^(Same place|Fixed|Matches the comment)\? /;
/** "(sure, 93%)", "(fairly sure, 81%)", "(unsure, 54%)" at the end of a combiner line. */
const CERT_RE = /\s*\((?:sure|fairly sure|unsure), \d+%\)$/i;
/** "(81%)" inside the below-threshold line: the stamp's meta line already gives the certainty. */
const PCT_RE = /\s*\(\d+%\)/g;
/**
 * Combiner lines that only restate a punch-list row without a number: an "Unsure" or "No" answer, or the
 * photo-checks row's count (src/pipeline/verdict.js combine()).
 */
const RESTATE_RE = /^(?:Ghostline can't tell if |The after photo doesn't match the comment$|\d+ photo checks found something)/;

function clean(text) {
  return String(text || '')
    .replace(CERT_RE, '')
    .replace(PCT_RE, '')
    .trim();
}

/**
 * @param {string[]} reasons verdict.reasons
 * @param {string} [status]  verdict.verdict ('pass' | 'fail' | 'uncertain')
 * @param {{detail?:string}[]} [flags] verdict.flags: their sentences are already in the photo-checks row
 * @returns {{ lead: string|null, why: string[] }}
 */
export function splitReasons(reasons, status, flags = []) {
  const list = Array.isArray(reasons) ? reasons.filter((r) => typeof r === 'string' && r.trim()) : [];
  const notes = {};
  const rest = [];
  for (const r of list) {
    const m = r.match(NOTE_RE);
    if (m) notes[m[1]] = r.slice(m[0].length).trim();
    else rest.push(r);
  }
  // Lead: the model's own observation. A different-place fail leads with what the model saw instead.
  const differentPlace = status === 'fail' && /different place/i.test(rest[0] || '');
  const observed = status === 'uncertain' ? null : differentPlace ? notes['Same place'] : notes.Fixed;
  const leadText = observed || clean(rest[0]) || null;
  // Why: leave out the lines that only restate a punch-list answer (they carry the certainty), the lead and
  // the photo-check sentences the photo-checks row already shows.
  const details = (Array.isArray(flags) ? flags : [])
    .map((f) => (typeof f?.detail === 'string' ? f.detail.trim() : ''))
    .filter(Boolean);
  const isFlagLine = (r) => details.some((d) => r === d || r.endsWith(`(${d})`));
  const why = [
    ...rest.filter((r) => !CERT_RE.test(r) && !RESTATE_RE.test(r) && clean(r) !== leadText && !isFlagLine(r)),
    ...Object.values(notes).filter((v) => v && v !== leadText),
  ];
  // The lead is shown as a sentence: the combiner's lines (src/pipeline/verdict.js) carry no full stop.
  // A closing quote or bracket after the stop still ends the sentence.
  const lead = leadText && !/[.!?\u2026]["'\u201d\u2019)]*$/.test(leadText) ? `${leadText}.` : leadText;
  return { lead, why };
}
