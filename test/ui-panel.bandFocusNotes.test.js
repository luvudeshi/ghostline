// Panel CSS regressions (static/panel/src/styles.css):
//  - #325 moved the light-mode focus ring to --bp-focus (#12507A, the dark band's own end colour) and gave
//    the cyan ring back only to the hero band and the floating rail. The capture screen's dark header
//    band was missed: a 1.0-1.3:1 ring on the Close button (WCAG 1.4.11 wants 3:1).
//  - #341 moved the Done-gate note and the 'after photo was removed' warning under the stamp
//    (.gl-hero-next), but the card and tone-stripe rules are keyed on the .gl-notes parent: the two
//    notes lost their sheet, padding and red/green/ochre/ink stripe.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(ROOT, 'static/panel/src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every top-level rule as { selectors: string[], body: string } (at-rule wrappers are skipped). */
function rules() {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selectors = m[1]
      .trim()
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    out.push({ selectors, body: m[2] });
  }
  return out;
}
const ALL = rules();
/** Selectors of the rules whose body matches `decl`. */
const selectorsWith = (decl) => ALL.filter((r) => decl.test(r.body)).flatMap((r) => r.selectors);

const CAPTURE_BAND = '.gl-capture:not(.is-phone) > .gl-capture-head';

describe('panel: dark bands keep the cyan focus ring in light mode', () => {
  it('the capture screen header band is a dark ink band', () => {
    const band = ALL.find((r) => r.selectors.includes(CAPTURE_BAND) && /background:/.test(r.body));
    expect(band?.body).toMatch(/linear-gradient\(135deg, var\(--bp-ink\), var\(--bp-ink-2\)\)/);
  });

  it('it switches --bp-focus back to cyan, like the hero band and the floating rail', () => {
    const cyan = selectorsWith(/--bp-focus:\s*var\(--bp-cyan\)/);
    expect(cyan).toEqual(expect.arrayContaining(['.gl-band', '.gl-rail:not(.gl-rail-docked)', CAPTURE_BAND]));
  });
});

describe('panel: the gate note and the after-gone warning under the stamp keep their card', () => {
  const card = selectorsWith(/box-shadow:\s*inset 0 4px 0 var\(--bp-stripe\)/);
  const padded = selectorsWith(/padding:\s*calc\(var\(--bp-sheet-pad\) \+ 4px\)/);
  const stripe = (color) => selectorsWith(new RegExp(`--bp-stripe:\\s*var\\(--bp-${color}\\)`));

  it('sheet, stripe and padding, as in the notes list', () => {
    for (const parent of ['.gl-notes', '.gl-hero-next']) {
      expect(card).toEqual(expect.arrayContaining([`${parent} > .gl-note`, `${parent} > .gl-gate`]));
      expect(padded).toEqual(expect.arrayContaining([`${parent} > .gl-note`, `${parent} > .gl-gate`]));
    }
  });

  it('tone stripes: blocked red, open green, held ochre, other gates ink, the after-gone warning red', () => {
    for (const parent of ['.gl-notes', '.gl-hero-next']) {
      expect(stripe('fail')).toEqual(expect.arrayContaining([`${parent} > .gl-note-fail`, `${parent} > .gl-gate.gl-gate-blocked`]));
      expect(stripe('pass')).toEqual(expect.arrayContaining([`${parent} > .gl-note-pass`, `${parent} > .gl-gate.gl-gate-open`]));
      expect(stripe('review')).toEqual(expect.arrayContaining([`${parent} > .gl-gate.gl-gate-held`]));
      expect(stripe('ink-2')).toEqual(expect.arrayContaining([`${parent} > .gl-gate`]));
    }
  });
});
