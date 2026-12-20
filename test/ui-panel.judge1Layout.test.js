// Panel layout regressions from the smoke screenshots (judge review):
//  - The empty state: the "Ghostline needs a photo of the problem" card stopped about 57px above the drawing
//    beside it on a wide panel, leaving a ragged edge above "No photos to try it with?".
//  - The sample tour strip left "spot." alone on its second line, and the "No phone at hand?" card left
//    "minute." alone on its last line.
//  - The header band's sentence ("Comparing the after photo with the before photo.") left "photo." alone on
//    its second line on a phone.
//  - Reading the before photo: the photo's sheet stopped about 150px short of its column (the bare figure
//    was the sheet, capped at maxHeight * aspect), and the caption had no date, unlike the next screen.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every innermost rule as { selectors, body } (at-rule wrappers are skipped). */
function rules(css) {
  const out = [];
  const text = noComments(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const selectors = m[1]
      .trim()
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    out.push({ selectors, body: m[2] });
  }
  return out;
}

const styles = rules(src('static/panel/src/styles.css'));
const sample = rules(src('static/panel/src/components/sample.css'));
const bodyOf = (all, selector) =>
  all
    .filter((r) => r.selectors.includes(selector))
    .map((r) => r.body)
    .join('\n');

describe('empty state: the drawing and the text card end on the same line', () => {
  it('the text card stretches to the row like the drawing does', () => {
    const stretched = styles.filter((r) => /align-self:\s*stretch/.test(r.body)).flatMap((r) => r.selectors);
    expect(stretched).toEqual(expect.arrayContaining(['.gl-empty-mat', '.gl-empty > .gl-prose']));
  });

  it('keeps the reading width of the copy inside the card', () => {
    expect(bodyOf(styles, '.gl-empty > .gl-prose > *')).toMatch(/max-width:\s*var\(--gl-measure\)/);
  });
});

describe('no one-word last line in the tour, the sample offer and the header band', () => {
  it('the tour sentence and the sample offer text wrap "pretty", keeping their reading width', () => {
    expect(bodyOf(sample, '.gl-tour-what')).toMatch(/text-wrap:\s*pretty/);
    expect(bodyOf(sample, '.gl-sample-offer-text')).toMatch(/text-wrap:\s*pretty/);
    expect(bodyOf(sample, '.gl-tour-text')).toMatch(/max-width:\s*var\(--gl-measure\)/);
    expect(bodyOf(sample, '.gl-sample-offer-text')).toMatch(/max-width:\s*var\(--gl-measure\)/);
  });

  it('the header band sentence is balanced', () => {
    expect(bodyOf(styles, '.gl-band .gl-status-text')).toMatch(/text-wrap:\s*balance/);
  });
});

describe('reading the before photo: same sheet and caption as the screen that follows', () => {
  const pending = noComments(src('static/panel/src/components/EmptyState.jsx')).split('export function PendingBaseline')[1];

  it('puts the photo on a hero sheet, at the size the next screen uses, with a dated caption', () => {
    expect(pending).toMatch(/<div className="gl-sheet gl-sheet-hero">\s*<Photo/);
    expect(pending).toMatch(/maxHeight=\{520\}/);
    expect(pending).toMatch(/caption=\{photoCaption\('Before', null, beforeCreated\)\}/);
    expect(pending).not.toMatch(/caption="Before"/);
  });

  it('the panel passes the before photo attach time', () => {
    const app = src('static/panel/src/App.jsx');
    expect(app).toMatch(/<PendingBaseline[\s\S]*?beforeCreated=\{data\.photos\?\.before\?\.created\}/);
  });

  it('the wide two-column layout keys on the sheet, and the sheet fills the first column', () => {
    const wide = styles.flatMap((r) => r.selectors);
    const SECTION = '.gl-app > section.gl-stack:has(> .gl-sheet:first-child + .gl-punch)';
    expect(wide).toEqual(expect.arrayContaining([SECTION, `${SECTION} > .gl-sheet:first-child`, `${SECTION} > :not(:first-child)`]));
    // The bare figure is no longer painted as a sheet: its inline max-width would cap the sheet again.
    expect(styles.flatMap((r) => r.selectors).some((s) => /section\.gl-stack > \.gl-photo:first-child/.test(s))).toBe(false);
    expect(styles.flatMap((r) => r.selectors).some((s) => /\.gl-photo:first-child \+ \.gl-punch/.test(s))).toBe(false);
  });
});
