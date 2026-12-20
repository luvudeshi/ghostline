import { VerdictGlyph } from './Icons.jsx';

/** The three outcomes a review can end in, in stamp order. The chosen one is inked; the others stay hollow. */
const OUTCOMES = [
  { state: 'pass', label: 'Verified' },
  { state: 'fail', label: 'Not fixed' },
  { state: 'uncertain', label: 'Needs review' },
];

/**
 * The review stamp (Blueline v2, section 2.3): the verdict drawn like the stamp facilities teams put on a
 * submittal. Square, double ruled in the verdict ink, never rotated. Purely presentational.
 *
 * `state` 'pending' draws the waiting stamp: one dashed rule and no outcome chosen. 'waiting' is the same stamp
 * with a still glyph, for when the next move is the user's (no check is running).
 * `as` is the element for the word ('h2' keeps the verdict's heading; 'p' for previews).
 * The outcome row repeats what the word already says, so it is hidden from assistive technology.
 *
 * @param {{state:'pass'|'fail'|'uncertain'|'pending'|'waiting', word:React.ReactNode, reason?:React.ReactNode,
 *   meta?:React.ReactNode, sign?:React.ReactNode, as?:string, role?:string, className?:string}} props
 */
export function ReviewStamp({ state = 'pending', word, reason, meta, sign, as: Word = 'p', role, className = '' }) {
  const chosen = OUTCOMES.some((o) => o.state === state) ? state : null;
  return (
    <div className={`gl-stamp gl-stamp-${chosen || 'pending'} ${className}`} role={role}>
      <div className="gl-stamp-head">
        <VerdictGlyph state={chosen || (state === 'waiting' ? 'waiting' : 'pending')} size={20} className="gl-stamp-glyph" />
        <Word className="gl-stamp-word">{word}</Word>
      </div>
      {reason ? <p className="gl-stamp-reason">{reason}</p> : null}
      <ul className="gl-stamp-outcomes" aria-hidden="true">
        {OUTCOMES.map((o) => (
          <li key={o.state} className={o.state === chosen ? 'is-chosen' : undefined}>
            <VerdictGlyph state={o.state} size={12} />
            <span>{o.label}</span>
          </li>
        ))}
      </ul>
      {meta ? (
        <p className="gl-stamp-meta" data-gl-numeric>
          {meta}
        </p>
      ) : null}
      {sign ? (
        <p className="gl-stamp-sign" data-gl-numeric>
          {sign}
        </p>
      ) : null}
    </div>
  );
}
