// Audit page fixes from the judge pass on the smoke screenshots. static/* deps are not installed in CI, so these pin
// the source and the stylesheet rules (as the other ui-audit tests do).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manualSteps } from '../src/resolvers/sampleGate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const css = read('static/audit/src/styles.css');
const firstRunCss = read('static/audit/src/components/firstRun.css');

/** The body of the block that starts with `head` (an at-rule or a selector), preferring one that starts a line. */
function block(src, head) {
  const top = src.indexOf(`\n${head} {`);
  const start = top >= 0 ? top + 1 : src.indexOf(`${head} {`);
  if (start < 0) return null;
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}' && (depth -= 1) === 0) return src.slice(src.indexOf('{', start) + 1, i);
  }
  return null;
}

describe('a stalled or stopped audit reads as partial (J9)', () => {
  const tab = read('static/audit/src/components/AuditTab.jsx');
  it('the headline says "So far" for a stalled or stopped run', () => {
    expect(tab).toContain("const partial = stalled || run?.state === 'error';");
    expect(tab).toContain('if (audited > 0 && (active || partial)) sentence = `So far, ${counts.fail} of ${audited} checked work items still show the problem.`;');
  });
  it('keeps the "Checked N of M" line and a part-filled bar instead of a finished one', () => {
    expect(tab).toMatch(/const showProgress =\s*active \|\| \(partial && \(Number\(run\?\.eligible\) \|\| Number\(run\?\.total\)\) > 0\)/);
    expect(tab).toMatch(/\? partial\s*\? `Checked \$\{run\.processed \?\? audited\} of \$\{denom\} work items`/);
    expect(tab).toContain('<ProgressBar value={active || partial ? progress : 100}');
  });
  it('with nothing checked yet, it does not say the eligible work items lack photos', () => {
    const at = tab.indexOf('else if (partial && denom > 0)');
    expect(at).toBeGreaterThan(tab.indexOf('else if (active) sentence'));
    expect(at).toBeLessThan(tab.indexOf('have both photos.`'));
    expect(tab).toContain('`So far, none of the ${plural(denom, \'work item\')} with both photos has been checked.`');
    expect(tab).toContain('`So far, ${plural(counts.skipped, \'work item\')} could not be checked.`');
  });
});

describe('review queue quote sits under the answer (J10)', () => {
  it('the repair comment is its own block, not inline after the answer', () => {
    const rule = block(css, '.answer__quote');
    expect(rule).toMatch(/display:\s*block;/);
    expect(rule).toMatch(/margin-top:\s*var\(--gl-space-1\);/);
    expect(read('static/audit/src/components/ReviewTab.jsx')).toContain('<span className="answer__quote">&ldquo;{item.resolutionComment}&rdquo;</span>');
  });
});

describe('the work item table fits below 900px (J11)', () => {
  it('Closed by and Certainty leave the table below 900px, not only below 760px', () => {
    const narrow = block(css, '@container app (max-width: 899px)');
    expect(narrow).toMatch(/\.worklist \.col-who,\s*\.worklist \.col-cert \{\s*display: none;/);
    expect(block(css, '@container app (max-width: 759px)') || '').not.toMatch(/col-cert/);
  });
});

describe('long titles wrap without a lone last word (J18)', () => {
  it('the work item summary uses text-wrap: pretty', () => {
    expect(block(css, '.worklist__summary')).toMatch(/text-wrap:\s*pretty;/);
  });
});

describe('the sample list on a phone lines up (J17)', () => {
  it('below 520px every summary starts on its own line under the key', () => {
    const narrow = block(firstRunCss, '@container app (max-width: 519px)');
    expect(block(narrow, '.guide-live__summary')).toMatch(/flex-basis:\s*100%;/);
    // Wider screens keep the key and summary side by side.
    expect(block(firstRunCss, '.guide-live__summary')).not.toMatch(/flex-basis/);
  });
});

describe('the manual Done gate step names two buttons (J12)', () => {
  it('does not read "select Select and Add"', () => {
    const step = manualSteps('GHST')[2];
    expect(step).not.toMatch(/Select and Add/);
    expect(step).toMatch(/select Select, then select Add\.$/);
    expect(read('static/audit/src/dev/mockBridge.js')).not.toMatch(/select Select and Add/);
  });
});
