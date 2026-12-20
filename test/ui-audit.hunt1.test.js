// Regression guards for the Audit page bugs Saatvik's hunt found after #344 and #349 (Dec 20). The UI has no DOM
// test harness in CI (static/* deps are not installed there), so these test the pure helpers and pin the source
// shapes; the smoke (`audit: gap label and gap bars fit`, and PAGE_CHECKS on audit:done / audit:running) measures
// them in a browser.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dimLabelPlace } from '../static/audit/src/lib/dimLabel.js';
import { dateTimeWords, fullDateTimeWords } from '../static/audit/src/lib/dates.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const css = read('static/audit/src/styles.css');
const tab = read('static/audit/src/components/AuditTab.jsx');
const chart = read('static/audit/src/components/AssigneeChart.jsx');
const detail = read('static/audit/src/components/ItemDetail.jsx');

/** The declarations of the first rule with exactly this selector line (at the start of a line, any indent). */
function ruleBody(selector, from = 0) {
  const re = new RegExp(`\\n\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`, 'g');
  re.lastIndex = from;
  const m = re.exec(css);
  if (!m) return null;
  const open = css.indexOf('{', m.index);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('audit headline: the "N points not verified" label fits its gap (1)', () => {
  // About 125px of text since #344 made it "31 points not verified".
  const label = 125;

  it('stays in the line only with 12px of line on each side of the padded label', () => {
    expect(dimLabelPlace(label + 36, 600, label)).toBe('in');
    expect(dimLabelPlace(label + 35, 600, label)).toBe('left');
    // 1280px page, 69% verified (scenario=done): a 136px gap no longer holds it (it covered both ticks).
    expect(dimLabelPlace(0.31 * 440, 0.69 * 440, label)).toBe('left');
    // 600px page, scenario=done: room for it in the line.
    expect(dimLabelPlace(0.31 * 560, 0.69 * 560, label)).toBe('in');
  });

  it('goes left of the verified end when that fits, else hangs under the line', () => {
    // 375px, 78% verified (the review scenario after approving the queue): it ran 11px out of the card.
    expect(dimLabelPlace(0.22 * 305, 0.78 * 305, label)).toBe('left');
    // A 250px track at 45%: neither side holds it.
    expect(dimLabelPlace(0.55 * 250, 0.45 * 250, label)).toBe('below');
  });

  it('DimensionLine measures the label (not a percentage threshold) and hands its width to CSS as --lw', () => {
    const dim = tab.slice(tab.indexOf('function DimensionLine'), tab.indexOf('function DimensionLine') + 2500);
    expect(tab).not.toMatch(/100 - from < 22/);
    expect(dim).toMatch(/setPlace\(dimLabelPlace\(/);
    expect(dim).toMatch(/ro\.observe\(lab\)/);
    expect(dim).toMatch(/'--lw': `\$\{lw\}px`/);
    expect(dim).toMatch(/ref=\{labelRef\} className="dim__label"/);
  });

  it('the outside placements are clamped inside the track by --lw', () => {
    expect(ruleBody('.dim--left .dim__label')).toMatch(/left: max\(0px, calc\(var\(--from\) - var\(--gl-space-2\) - var\(--lw, 0px\)\)\);/);
    expect(ruleBody('.dim--below .dim__label')).toMatch(
      /left: clamp\(calc\(var\(--lw, 0px\) \/ 2\), calc\(\(var\(--from\) \+ 100%\) \/ 2\), calc\(100% - var\(--lw, 0px\) \/ 2\)\);/
    );
    expect(ruleBody('.dim--narrow .dim__label')).toMatch(/padding: 0;/);
  });
});

describe('where the gap is: a clean record is not red (2)', () => {
  it('"0 not fixed" gets the neutral modifier, a count above zero keeps the fail colour', () => {
    expect(chart).toMatch(/className=\{r\.fail > 0 \? "gap__sub" : "gap__sub gap__sub--none"\}/);
    expect(ruleBody('.gap__sub')).toMatch(/color: var\(--gl-fail\);/);
    expect(ruleBody('.gap__sub--none')).toMatch(/color: var\(--gl-text-subtle\);/);
    expect(css.indexOf('\n.gap__sub--none {')).toBeGreaterThan(css.indexOf('\n.gap__sub {'));
  });
});

describe('where the gap is: bars keep a readable length in the two-column layout (3)', () => {
  it('the value column holds "19 of 19 verified" (97px) without starving the bars', () => {
    expect(ruleBody('.gap')).toMatch(/--value-w: 7\.25rem;/);
  });

  it('the chart is its own size container and narrows the name column when narrow', () => {
    expect(ruleBody('.gap')).toMatch(/container: gap \/ inline-size;/);
    const at = css.indexOf('@container gap (max-width: 459px)');
    expect(at).toBeGreaterThan(0);
    expect(ruleBody('.gap__ruler', at)).toMatch(/--name-w: 9rem;/);
    expect(css.slice(at, css.indexOf('}', at))).toMatch(/\.gap__rows,\s*\.gap__ruler \{/);
  });
});

describe('evidence view: the "Closed as Done" tooltip keeps the year (4)', () => {
  it('fullDateTimeWords always carries the year; dateTimeWords stays short', () => {
    const d = new Date(2025, 10, 15, 18, 0);
    expect(fullDateTimeWords(d)).toBe(d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    expect(fullDateTimeWords(d)).toMatch(/2025/);
    expect(fullDateTimeWords(d.toISOString())).toBe(fullDateTimeWords(d));
    expect(dateTimeWords(d)).not.toMatch(/2025/);
    expect(fullDateTimeWords('nope')).toBeNull();
    expect(fullDateTimeWords(null)).toBeNull();
    expect(fullDateTimeWords('')).toBeNull();
  });

  it('ItemDetail titles the closed date with the full timestamp', () => {
    expect(detail).toMatch(/title=\{fullDateTimeWords\(item\.resolvedAt\) \|\| undefined\}/);
    expect(detail).not.toMatch(/\bdateTimeWords\(/);
  });
});
