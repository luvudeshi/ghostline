// Panel fixes from Saatvik538's regression hunt, part 2 (both from #341):
//  1. "Show result card" opens the result card straight under its button, not at the end of the screen
//     (about 1,600px below the button on a phone). The smoke interaction 'result card opens under its button'
//     measures it at 375 x 812.
//  2. The "Came back" sentence keeps its last work item key and the comma after it on one line, so at 375px no
//     line starts with ", which were closed as fixed."
// JSX is checked as source here, like the other panel UI tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, 'static/panel/src', p), 'utf8');
const noComments = (s) => s.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');

describe('panel: the result card opens under "Show result card"', () => {
  const card = noComments(src('components/VerdictCard.jsx'));

  it('renders the card inside .gl-hero, right after .gl-hero-next, and nowhere else', () => {
    const hero = card.indexOf('<div className="gl-hero">');
    const next = card.indexOf('<div className="gl-hero-next">');
    const button = card.indexOf("'Show result card'");
    const evidence = card.indexOf('<div className="gl-evidence"');
    const detail = card.indexOf('<div className="gl-split-detail">');
    expect(hero).toBeGreaterThan(-1);
    expect(next).toBeGreaterThan(hero);
    expect(button).toBeGreaterThan(next);
    expect(evidence).toBeGreaterThan(button);
    expect(evidence).toBeLessThan(detail);
    // Only one result card.
    expect(card.match(/Result card, as attached to the work item/g)).toHaveLength(1);
    expect(card.match(/attachmentId=\{verdict\.evidenceAttachmentId\}/g)).toHaveLength(1);
  });

  it('keeps aria-expanded, and points aria-controls at the card while it is open', () => {
    expect(card).toMatch(/aria-expanded=\{showEvidence\}/);
    expect(card).toMatch(/aria-controls=\{showEvidence \? evidenceId : undefined\}/);
    expect(card).toMatch(/<div className="gl-evidence" id=\{evidenceId\} ref=\{evidenceRef\}>/);
  });

  it('brings the opened card into view without motion when reduced motion is asked for', () => {
    expect(card).toMatch(/scrollIntoView\(\{ block: 'nearest', behavior: reduce \? 'auto' : 'smooth' \}\)/);
    expect(card).toMatch(/prefers-reduced-motion: reduce/);
  });
});

describe('panel: no line of the "Came back" sentence starts with a comma', () => {
  const note = noComments(src('components/RecurrenceNote.jsx'));
  const css = src('styles.css');

  it('wraps the last key and its comma in one nowrap span', () => {
    expect(note).toMatch(/\{last \? <span className="gl-nowrap">\{link\},<\/span> : link\}/);
    // The comma after the keys comes only from that span, or after "and N more".
    expect(note).toMatch(/` and \$\{items\.length - 3\} more,`/);
    expect(note).not.toMatch(/: ''\}, which/);
    expect(css).toMatch(/\.gl-nowrap \{\s*white-space: nowrap;\s*\}/);
  });

  it('still joins the keys with ", " and a last " and "', () => {
    expect(note).toMatch(/const last = i === Math\.min\(items\.length, 3\) - 1 && items\.length <= 3;/);
    expect(note).toMatch(/\{i \? \(last \? ' and ' : ', '\) : ''\}/);
  });
});
