// Regression guards for the getting-started guide (static/audit/src/components/FirstRunGuide.jsx).
// The UI has no DOM test harness in CI, so this pins the source shape, like ui-audit.hunt4.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(path.join(ROOT, 'static/audit/src/components/FirstRunGuide.jsx'), 'utf8');
const app = readFileSync(path.join(ROOT, 'static/audit/src/App.jsx'), 'utf8');

describe('guide: "Run the audit" names the audit that is really below', () => {
  const start = guide.indexOf('<h3 className="guide-step__title">Run the audit</h3>');
  const stepSrc = guide.slice(start, guide.indexOf('</li>', start));

  it('says "is below" only when the sample project is the one shown', () => {
    expect(start).toBeGreaterThan(0);
    expect(guide).toContain('const sampleShown = Boolean(sampleKey) && info.projectKey === sampleKey;');
    expect(stepSrc).toContain('? sampleShown\n                    ? `The audit of ${sampleKey} is below:');
    expect(stepSrc).toContain(': `Open the audit of ${sampleKey} to see the closed work items');
  });

  it('offers a button to open the sample audit when another project is shown', () => {
    expect(stepSrc).toContain('{step.audit.done && !sampleShown && (');
    expect(stepSrc).toContain('onClick={() => onShowSampleAudit?.(sampleKey)}');
    expect(stepSrc).toContain('Open the audit of {sampleKey}');
  });

  it('App switches to the sample project and its audit tab', () => {
    const at = app.indexOf('onShowSampleAudit={(key) => {');
    expect(at).toBeGreaterThan(0);
    const body = app.slice(at, app.indexOf('}}', at));
    expect(body).toContain('chooseProject(key);');
    expect(body).toContain("selectTab('audit');");
  });
});

describe('guide: step 5 stays done for the visit when storage is blocked', () => {
  it('writeBlocked keeps the result in memory before trying storage', () => {
    expect(guide).toContain('const memBlocked = new Map();');
    const at = guide.indexOf('function writeBlocked(projectKey, value) {');
    const body = guide.slice(at, guide.indexOf('\n}', at));
    expect(body.indexOf('memBlocked.set(projectKey, value);')).toBeGreaterThan(0);
    expect(body.indexOf('memBlocked.set(projectKey, value);')).toBeLessThan(body.indexOf('try {'));
  });

  it('a guide reload falls back to the in-memory result when storage has none', () => {
    expect(guide).toContain('setBlocked(sampleKey ? readBlocked(storage(), sampleKey) || memBlocked.get(sampleKey) || null : null);');
  });
});
