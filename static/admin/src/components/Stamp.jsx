import React from 'react';
import { Glyph } from './Icons.jsx';

/*
 * The review stamp (docs/design/BLUELINE_V2.md, section 2.3): the stamp a checker puts on a drawing
 * or submittal. Square, never rotated, sentence case. A decided stamp has a double rule in the state
 * ink (2px outer, 3px gap, 1px inner) on the state wash. A stamp still waiting to be filled in
 * ("pending" or "idle") has one dashed rule. Same markup and class names as the panel's verdict stamp.
 *
 * `glyph` overrides the head glyph (a finished check that is not yet signed off shows a still circle,
 * not the traced "checking" one). Purely presentational. `items` is the row under the rule: the chosen or finished ones are inked
 * with a filled glyph, the rest are hollow. The row repeats information that is already on the page,
 * so it is hidden from assistive tech.
 */
export function Stamp({ tone = 'pending', glyph = tone, word, reason, items, foot, className = '' }) {
  const waiting = tone === 'pending' || tone === 'idle';
  return (
    <div className={`stamp stamp--${tone} ${waiting ? 'stamp--waiting' : ''} ${className}`}>
      <p className="stamp__head">
        <Glyph tone={glyph} className={`stamp__glyph ${waiting ? '' : 'glyph--solid'}`} />
        <span className="stamp__word">{word}</span>
      </p>
      {reason && <p className="stamp__reason">{reason}</p>}
      {items?.length > 0 && (
        <ul className="stamp__items" aria-hidden="true">
          {items.map((it) => (
            <li key={it.label} className={`stamp__item ${it.on ? 'is-on' : ''}`}>
              <Glyph tone={it.tone} className={it.on ? 'glyph--solid' : 'glyph--hollow'} />
              <span>{it.label}</span>
            </li>
          ))}
        </ul>
      )}
      {foot && (
        <p className="stamp__foot" data-gl-numeric>
          {foot}
        </p>
      )}
    </div>
  );
}
