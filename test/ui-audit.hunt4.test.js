// Regression guard for the finished progress line of a watched audit (static/audit/src/components/AuditTab.jsx).
// The UI has no DOM test harness in CI, so this pins the source shape, like ui-audit.hunt1.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tab = readFileSync(path.join(ROOT, 'static/audit/src/components/AuditTab.jsx'), 'utf8');

describe('audit: a finished run counts only the work items it could check', () => {
  const start = tab.indexOf('className="headline__progress-text"');
  const line = tab.slice(start, tab.indexOf('</p>', start));

  it('says "Checked N of M" with the Checked tile count when some could not be checked', () => {
    expect(start).toBeGreaterThan(0);
    expect(line).toContain("counts.skipped > 0\n                    ? `Checked ${audited} of ${denom || run.processed || 0} work items`");
    expect(line).toContain('`Checked all ${denom || run.processed || 0} work items`');
  });

  it('shows the not-sure glyph instead of the pass glyph when some could not be checked', () => {
    // A stalled or stopped run (partial) shows the not-sure glyph too.
    expect(line).toContain("verdict={active ? 'pending' : partial || counts.skipped > 0 ? 'uncertain' : 'pass'}");
  });
});

describe('guide: "See the gate block a fake fix" when every open sample already passes', () => {
  const guide = readFileSync(path.join(ROOT, 'static/audit/src/components/FirstRunGuide.jsx'), 'utf8');

  it('says the open samples already passed instead of asking to load the sample data again', () => {
    expect(guide).toContain('openCount: openSamples.length');
    const passed = guide.indexOf('already passed, so Jira would let it through');
    const reload = guide.indexOf('Load the sample data again');
    expect(passed).toBeGreaterThan(0);
    expect(passed).toBeLessThan(reload);
  });
});
