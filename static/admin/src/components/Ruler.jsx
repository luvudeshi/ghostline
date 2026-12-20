import React, { useId } from 'react';
import { Glyph } from './Icons.jsx';

/*
 * The threshold ruler: the one bold element on the settings page.
 * A drafting ruler from the lowest allowed minimum to 100% certainty. Example fixes sit above it as
 * shape-coded marks. Dragging the index re-sorts them live: at or above the index a fix is verified
 * on its own (viridian circle), below it the fix waits for a reviewer (ochre diamond).
 */

/** Illustrative verdicts where all three questions came back "yes"; Ghostline uses the lowest certainty. */
export const EXAMPLE_FIXES = [
  { id: 'tile', text: 'Ceiling tile replaced, room 204', certainty: 97 },
  { id: 'oil', text: 'Oil cleaned up under pump 3', certainty: 89 },
  { id: 'graffiti', text: 'Graffiti painted over, stairwell B', certainty: 83 },
  { id: 'door', text: 'Door closer adjusted, frame half in shadow', certainty: 76 },
  { id: 'light', text: 'Dock light replaced, shot from a lower angle', certainty: 71 },
  { id: 'lagging', text: 'Pipe lagging refitted, glare on the bend', certainty: 64 },
  { id: 'floor', text: 'Cracked floor tile, after photo slightly blurred', certainty: 55 },
];

/** Certainty in words first (DESIGN_SYSTEM.md, microcopy rule 5). */
export function certaintyWord(c) {
  if (c >= 85) return 'Sure';
  if (c >= 60) return 'Fairly sure';
  return 'Unsure';
}

const TICKS = (lo, hi) => {
  const out = [];
  for (let v = Math.ceil(lo / 5) * 5; v <= hi; v += 5) out.push(v);
  return out;
};

function Axis({ lo, hi, pct }) {
  return (
    <div className="axis" aria-hidden="true">
      {TICKS(lo, hi).map((v) => (
        <span key={v} className={`axis__tick ${v % 10 === 0 ? 'axis__tick--major' : ''}`} style={{ left: `${pct(v)}%` }} />
      ))}
    </div>
  );
}

function AxisLabels({ lo, hi, pct, step = 10, value = null }) {
  // Labels give way to the value tag under the index, so they never collide.
  const labels = TICKS(lo, hi).filter((v) => v % step === 0 && (value == null || Math.abs(v - value) > 3));
  return (
    <div className="axis-labels" aria-hidden="true">
      {labels.map((v) => (
        <span key={v} className="axis-labels__label" style={{ left: `${pct(v)}%` }} data-gl-numeric>
          {v}
        </span>
      ))}
      {value != null && (
        <span className="axis-labels__value" style={{ left: `${pct(value)}%` }} data-gl-numeric>
          {value}%
        </span>
      )}
    </div>
  );
}

export function ThresholdControl({ id, value, limits, onChange, savedValue, describedBy }) {
  const [lo, max] = limits || [50, 99];
  const hi = 100;
  const pct = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100;
  const n = Number(value);
  const valid = Number.isFinite(n) && n >= lo && n <= max && String(value) !== '';
  const t = valid ? n : Number(savedValue) || lo;
  const passing = EXAMPLE_FIXES.filter((f) => f.certainty >= t);
  const waiting = EXAMPLE_FIXES.length - passing.length;
  const hintId = useId();
  const saved = Number(savedValue);

  const consequence = !valid
    ? `Enter a whole number from ${lo} to ${max} to see which example fixes pass.`
    : passing.length === EXAMPLE_FIXES.length
      ? `At ${t}%, all ${EXAMPLE_FIXES.length} example fixes pass on their own. None wait for a reviewer.`
      : passing.length === 0
        ? `At ${t}%, none of the ${EXAMPLE_FIXES.length} example fixes pass on their own. Every one waits for a reviewer.`
        : `At ${t}%, ${passing.length} of these ${EXAMPLE_FIXES.length} example fixes pass on their own. ${waiting} wait${waiting === 1 ? 's' : ''} for a reviewer.`;

  return (
    <div className="thr">
      <p className="thr__consequence" id={hintId} aria-live="polite">
        {consequence}
      </p>

      <div className="thr__stage">
        <div className="thr__regions" aria-hidden="true">
          <span className="thr__region thr__region--review">
            <Glyph tone="review" /> Waits for a reviewer
          </span>
          <span className="thr__region thr__region--pass">
            Passes on its own <Glyph tone="pass" />
          </span>
        </div>
        <div className="thr__plot">
          <div className="thr__zone" style={{ left: `${pct(t)}%` }} aria-hidden="true" />
          <div className="thr__lane" aria-hidden="true">
            {EXAMPLE_FIXES.map((f) => {
              const ok = f.certainty >= t;
              return (
                <span key={f.id} className={`thr__mark ${ok ? 'is-pass' : 'is-review'}`} style={{ left: `${pct(f.certainty)}%` }}>
                  <Glyph key={ok ? 'p' : 'r'} tone={ok ? 'pass' : 'review'} className="thr__glyph" />
                  <span className="thr__leader" />
                </span>
              );
            })}
          </div>
          <Axis lo={lo} hi={hi} pct={pct} />
          {Number.isFinite(saved) && saved !== t && (
            <span className="thr__was" style={{ left: `${pct(saved)}%` }} aria-hidden="true" title={`Saved value ${saved}%`} />
          )}
          <input
            id={id}
            className="thr__input"
            type="range"
            aria-label="Minimum certainty to pass on its own"
            min={lo}
            max={hi}
            step={1}
            value={t}
            onChange={(e) => onChange(String(Math.min(max, Number(e.target.value))))}
            // The live consequence line already says how many examples pass: keep the value short so each step is said once.
            aria-valuetext={`${t} percent`}
            aria-describedby={[hintId, describedBy].filter(Boolean).join(' ')}
          />
          <span className={`thr__index ${valid ? '' : 'is-invalid'}`} style={{ left: `${pct(t)}%` }} aria-hidden="true">
            <span className="thr__needle" />
            <span className="thr__pointer" />
          </span>
        </div>
        <AxisLabels lo={lo} hi={hi} pct={pct} value={t} />
      </div>

      <ul className="examples" aria-label="Example fixes at this setting">
        {EXAMPLE_FIXES.map((f, i) => {
          const ok = f.certainty >= t;
          const prevOk = i > 0 && EXAMPLE_FIXES[i - 1].certainty >= t;
          const cut = valid && !ok && (i === 0 || prevOk);
          return (
            <React.Fragment key={f.id}>
              {cut && (
                <li className="examples__cut" aria-hidden="true">
                  Your bar, {t}%
                </li>
              )}
            <li className={`examples__row ${ok ? 'is-pass' : 'is-review'}`}>
              <Glyph key={ok ? 'p' : 'r'} tone={ok ? 'pass' : 'review'} className="examples__glyph" />
              <span className="examples__text">{f.text}</span>
              <span className="examples__certainty" data-gl-numeric>
                {certaintyWord(f.certainty)}, {f.certainty}%
              </span>
              <span className="examples__outcome">
                <Glyph tone={ok ? 'pass' : 'review'} />
                {ok ? 'Verified' : 'Needs review'}
              </span>
            </li>
            </React.Fragment>
          );
        })}
      </ul>
    </div>
  );
}

/** Small ruler for one project's calibrated bar: a dashed tick at the site minimum, the needle at the project's value. */
export function MiniRuler({ value, base, lo = 50, hi = 100, label }) {
  const pct = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100;
  const v = Number(value);
  const b = Number(base);
  const has = Number.isFinite(v);
  const from = Math.min(pct(v), pct(b));
  const to = Math.max(pct(v), pct(b));
  return (
    <span className="mini-ruler" role="img" aria-label={label}>
      <Axis lo={lo} hi={hi} pct={pct} />
      {Number.isFinite(b) && <span className="mini-ruler__base" style={{ left: `${pct(b)}%` }} />}
      {has && Number.isFinite(b) && to > from && <span className="mini-ruler__shift" style={{ left: `${from}%`, width: `${to - from}%` }} />}
      {has && (
        <span className="mini-ruler__needle" style={{ left: `${pct(v)}%` }}>
          <span className="thr__pointer" />
        </span>
      )}
    </span>
  );
}
