// Admin layout guards from the Dec 20 screenshot review. The UI has no DOM test harness in CI, so these pin the CSS
// that fixed each defect; the pictures were checked in the mock admin at 1280 and 375, light and dark.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(ROOT, 'static/admin/src/styles.css'), 'utf8');

/** The declarations of the last rule with exactly this selector line. */
function lastRuleBody(selector) {
  const at = css.lastIndexOf(`\n${selector} {`);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('admin layout', () => {
  it('a loading card keeps the same gap as an error note before what follows it (Usage: the budget cards)', () => {
    expect(lastRuleBody('.loading-block:not(:last-child)')).toMatch(/margin-bottom: var\(--gl-space-3\);/);
    expect(lastRuleBody('.scope__error')).toMatch(/margin-block: 0 var\(--gl-space-3\);/);
    // after the card version of .loading-block, so nothing later resets it
    expect(css.lastIndexOf('\n.loading-block:not(:last-child) {')).toBeGreaterThan(css.lastIndexOf('\n.loading-block {'));
  });

  it('hero tile values wrap balanced, so a model name never leaves "5.5" alone on a line', () => {
    expect(lastRuleBody('.hero .title-block__value')).toMatch(/text-wrap: balance;/);
  });

  it('a label-name code chip stays on one line', () => {
    expect(lastRuleBody('code.label-name')).toMatch(/white-space: nowrap;/);
    expect(css.indexOf('\ncode.label-name {')).toBeGreaterThan(css.indexOf('\ncode {'));
  });
});
