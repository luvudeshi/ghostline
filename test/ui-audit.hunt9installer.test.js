// Regression guards for the sample data installer (hunt 9).
// The UI has no DOM test harness in CI, so the component checks pin the source shape, like ui-audit.hunt8audit.test.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const INSTALLER = 'static/audit/src/components/SampleDataInstaller.jsx';
const RESET = 'static/audit/src/components/SampleReset.jsx';

describe('installer: Reset live samples brings the attach buttons back', () => {
  it('SampleReset tells its parent once at least one sample reset', () => {
    const src = read(RESET);
    expect(src).toContain('export function SampleReset({ projectKey, toast, onReset }) {');
    expect(flat(src)).toContain("ok += 1; resetKeys.push(it.issueKey);");
    expect(flat(src)).toContain("setPhase('finished'); if (ok) onReset?.(resetKeys);");
  });

  it('the done view clears the attached state of the samples its reset reset', () => {
    const src = flat(read(INSTALLER));
    expect(src).toContain(
      "<SampleReset projectKey={projectKey} toast={toast} onReset={(keys) => setAfterBusy((b) => Object.fromEntries(Object.entries(b).filter(([id, v]) => v === 'busy' || !liveRows.some((r) => r.id === id && keys.includes(r.issueKey)))), ) } />",
    );
    // The attach button is only disabled while afterBusy has a value for the row.
    expect(src).toContain("disabled={Boolean(busy)} onClick={() => attachSampleAfter(r)}");
  });
});

describe('installer: a pending Done gate points to where Check again is', () => {
  it('the project note does not ask for a Check again button the card does not have', () => {
    const src = flat(read(INSTALLER));
    expect(src).toMatch(/g\?\.manual\?\.kind === 'pending' \? \/\/[^`]*`\$\{made\} Jira is still adding the Done gate to \$\{key\}\. Getting started checks it again when you close this card\.`/);
    expect(src).not.toContain('select Check again in Getting started');
    // The enforce reason is still shown as is.
    expect(src).toContain("g?.manual?.kind === 'enforce' ? `${made} ${g.manual.reason}`");
    // The guide that has Check again is hidden while the installer is open.
    expect(read('static/audit/src/App.jsx')).toContain('const guideShown = !sampleOpen &&');
    // Closing the card changes the guide's reload token, so it reads the gate again: that is the check the note promises.
    expect(read('static/audit/src/App.jsx')).toContain('reloadToken: `${auditNonce}:${sampleOpen}:${reviewsSaved}`');
    expect(flat(read('static/audit/src/components/FirstRunGuide.jsx'))).toContain('.sampleGateStatus(sampleKey) .then((g) => alive && setGateStatus(g))');
  });

  it('the live verification hint does not say to add a gate Jira is already adding', () => {
    const src = flat(read(INSTALLER));
    expect(src).toContain(
      "gate?.manual?.kind === 'pending' ? `Jira is still adding the Done gate to ${projectKey}. Once it is on, moving a work item to Done is blocked until it is really fixed.` : 'Moving it to Done is only blocked once the Done gate is on the workflow. Getting started shows how to add it.'",
    );
  });
});
