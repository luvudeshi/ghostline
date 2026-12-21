// Panel polish (critique 3):
//  1. "Use the sample after photo" sits in the baseline screen's hero, right under the capture buttons.
//  2. The context panel's lozenge for a screen waiting on a person uses the still waiting glyph.
//  3. The capture title's programmatic focus draws no ring; controls keep theirs.
//  4. The verdict punch list leads with the three questions; Photo checks leads only when it decided.
// JSX is checked as source here, like the other panel UI tests; the row order is a plain function.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { orderPunchRows } from '../static/panel/src/lib/punchOrder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, 'static/panel/src', p), 'utf8');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

describe('panel: the sample after photo offer sits under the capture buttons', () => {
  const baseline = src('components/BaselineView.jsx');
  const app = src('App.jsx');

  it('BaselineView renders the offer inside .gl-hero, right after the .gl-actions row', () => {
    const hero = baseline.indexOf('<div className="gl-hero">');
    const actions = baseline.indexOf('<div className="gl-actions">');
    const actionsEnd = baseline.indexOf('</div>', baseline.indexOf('Upload a photo instead'));
    const offer = baseline.indexOf('<SampleAfterOffer');
    const detail = baseline.indexOf('<div className="gl-split-detail">');
    expect(hero).toBeGreaterThan(-1);
    expect(actions).toBeGreaterThan(hero);
    expect(offer).toBeGreaterThan(actionsEnd);
    expect(offer).toBeLessThan(detail);
    // Nothing between the buttons and the offer.
    expect(baseline.slice(actionsEnd + '</div>'.length, offer).trim()).toBe('{onUseSample ?');
    expect(baseline).toMatch(/\{onUseSample \? \(?\s*<SampleAfterOffer onUse=\{onUseSample\} busy=\{sampleBusy\} \/>/);
  });

  it('App hands the offer to BaselineView and no longer renders it under the screen', () => {
    expect(app).not.toContain('<SampleAfterOffer');
    expect(app).toContain('onUseSample={offerSample ? onUseSampleAfter : null}');
    expect(app).toContain('sampleBusy={busy.sample}');
  });

  it('keeps the copy and the secondary button the smoke test finds by role and name', () => {
    const offer = src('components/SampleAfterOffer.jsx');
    expect(offer).toMatch(/<Button appearance="default" [^\n]*onClick=\{onUse\}>\s*Use the sample after photo\s*<\/Button>/);
    expect(offer).toContain('No phone at hand?');
  });
});

describe('panel: the context lozenge waits without tracing when a person is next', () => {
  const ctx = src('components/ContextView.jsx');
  const ui = src('components/ui.jsx');

  it('baselined, empty and a photo nobody has read use the waiting glyph; Ghostline’s own work keeps the pending one', () => {
    expect(ctx).toContain("const waitingOnPerson = screen === 'baselined' || screen === 'empty' || screen === 'needs-baseline';");
    expect(ctx).toMatch(/<Lozenge tone=\{meta\.tone\} glyph=\{waitingOnPerson \? 'waiting' : null\}>/);
  });

  it('Lozenge swaps only the glyph, never the state colour', () => {
    expect(ui).toMatch(/export function Lozenge\(\{ tone = 'neutral', children, bold = false, glyph = null \}\)/);
    expect(ui).toContain('className={`gl-lozenge gl-state-${state}');
    expect(ui).toContain('<VerdictGlyph state={glyph || state} size={12} />');
  });
});

describe('panel: the capture title takes focus without a ring', () => {
  const css = noComments(src('styles.css'));

  it('only the capture title loses the outline, and only for its tabindex=-1 focus', () => {
    expect(css).toMatch(/#gl-capture-title\[tabindex='-1'\]:focus \{\s*outline: none;\s*\}/);
    // No other plain :focus rule (not :focus-visible) takes the outline away.
    const plainFocus = (css.match(/[^{}]*\{[^{}]*outline:\s*(none|0)\b[^{}]*\}/g) || [])
      .map((r) => r.slice(0, r.indexOf('{')).trim())
      .filter((sel) => /:focus(?!-visible)/.test(sel));
    expect(plainFocus).toEqual(["#gl-capture-title[tabindex='-1']:focus"]);
  });

  it('controls keep their keyboard focus ring', () => {
    expect(css).toMatch(/\.gl-btn:focus-visible,\s*\.gl-icon-btn:focus-visible,\s*\.gl-link:focus-visible \{\s*outline: 2px solid var\(--bp-focus\);/);
  });

  it('the heading is still the programmatic focus target', () => {
    expect(src('components/capture/CaptureFlow.jsx')).toMatch(/id="gl-capture-title" ref=\{titleRef\} tabIndex=\{-1\}/);
  });
});

describe('panel: punch list order', () => {
  const rows = ['forensics', 'samePlace', 'defectResolved', 'claimSupported'].map((key) => ({ key }));
  const keys = (r) => r.map((x) => x.key);

  it('the three questions lead and Photo checks follows them', () => {
    expect(keys(orderPunchRows(rows, { decisiveKey: 'defectResolved' }))).toEqual(['samePlace', 'defectResolved', 'claimSupported', 'forensics']);
    // A reviewer's decision (no decisive row) reads the same way.
    expect(keys(orderPunchRows(rows, { decisiveKey: null }))).toEqual(['samePlace', 'defectResolved', 'claimSupported', 'forensics']);
  });

  it('Photo checks leads when it decided the verdict', () => {
    expect(keys(orderPunchRows(rows, { decisiveKey: 'forensics' }))).toEqual(keys(rows));
    // A hard flag stops the check before any question: Photo checks is the only row.
    expect(keys(orderPunchRows([{ key: 'forensics' }], { decisiveKey: 'forensics', stoppedEarly: true }))).toEqual(['forensics']);
  });

  it('does not change the rows it is given', () => {
    const copy = rows.slice();
    orderPunchRows(rows, { decisiveKey: 'samePlace' });
    expect(rows).toEqual(copy);
  });

  it('VerdictCard works out the decisive row first, then renders the ordered rows', () => {
    const card = src('components/VerdictCard.jsx');
    expect(card.indexOf('const decisiveKey')).toBeLessThan(card.indexOf('const shownRows = orderPunchRows(rows, { decisiveKey, stoppedEarly });'));
    expect(card).toContain('{shownRows.map((r, i) => (');
    expect(card).not.toMatch(/\{rows\.map\(/);
  });
});
