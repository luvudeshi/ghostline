// Audit page copy and the Teamwork Graph strip: what it says about who can read published verdicts,
// who can publish them, and which project a "more verdicts remain" note is about.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const COMPONENTS = 'static/audit/src/components';

const { moreRemainText, WORKSPACE_READERS_NOTE, ADMIN_ONLY_NOTE } = await import('../static/audit/src/components/TeamworkGraphStatus.jsx');

describe('Teamwork Graph strip', () => {
  it('"more verdicts remain" says publish again only for the project on screen', () => {
    expect(moreRemainText('FAC', 'FAC')).toBe('More verdicts remain: publish again.');
    // A redacted or older status without a project keeps the plain note.
    expect(moreRemainText(null, 'FAC')).toBe('More verdicts remain: publish again.');
    expect(moreRemainText('HSE', 'FAC')).toBe('More HSE verdicts remain: switch to HSE to continue.');
  });

  it('states plainly who can read published verdicts and who can publish', () => {
    expect(WORKSPACE_READERS_NOTE).toMatch(/^Published verdicts can be read by everyone in this workspace who can see Teamwork Graph objects\./);
    expect(ADMIN_ONLY_NOTE).toBe("Only a Jira admin can publish a project's existing verdicts.");
    const src = read(`${COMPONENTS}/TeamworkGraphStatus.jsx`);
    expect(src).toContain('{WORKSPACE_READERS_NOTE}');
    // The bulk-publish note follows the project it ran for, not the one on screen.
    expect(src).toContain('moreRemainText(bf.projectKey, projectKey)');
    expect(src).not.toMatch(/>\s*More verdicts remain: publish again\.\s*</);
    // Non-admins see no Publish button (the resolver refuses them anyway).
    expect(src).toMatch(/\{canPublish && \(\s*<button/);
    expect(src).toContain('status.canPublish !== false');
    // Non-admins are not told to publish again: they have no button.
    expect(src).toContain('bf.truncated && canPublish');
    // One status line: the amber note only for the project on screen; scope and privacy fold into a disclosure.
    expect(src).toContain("bf.projectKey === projectKey");
    expect(src).toMatch(/<details className="twg__about">\s*<summary>About publishing<\/summary>/);
  });
});

describe('audit copy says work item, and names the panel buttons', () => {
  it('Publish to Confluence never says ticket', () => {
    const src = read(`${COMPONENTS}/PublishReportButton.jsx`);
    expect(src).toContain('work items not fixed and method.');
    expect(src).not.toMatch(/still.broken/i);
    expect(src).toContain('work item summaries and assignee names');
    expect(src).not.toMatch(/\btickets?\b/i);
  });

  it('sample data points at the real panel buttons (Capture after photo, Verify attached photo)', () => {
    const src = read(`${COMPONENTS}/SampleDataInstaller.jsx`);
    expect(src).toContain('after photo attached. Open it and select Verify attached photo in the Ghostline panel.');
    expect(src.replace(/\s+/g, ' ')).toContain(
      'panel select Capture after photo, or select Use the sample after photo and then Verify with this photo.',
    );
    // The card shows what each sample tests, never the answer it should end with.
    expect(src).toContain('Tests: {t.short}');
    expect(src).not.toContain('m.label');
    expect(src).not.toContain('press Verify in the Ghostline panel');
    expect(src).not.toMatch(/select Verify fix\./);
    // The labels exist in the panel.
    const panel = read('static/panel/src/components/BaselineView.jsx');
    expect(panel).toMatch(/Capture after photo/);
    expect(panel).toMatch(/Verify attached photo/);
  });
});

describe('getting-started guide glyphs', () => {
  it('steps not done yet use a plain hollow circle, not the animated pending ring', () => {
    const src = read(`${COMPONENTS}/FirstRunGuide.jsx`);
    const glyph = src.slice(src.indexOf('function StepGlyph'), src.indexOf('function Suggestions'));
    expect(glyph).not.toContain("'pending'");
    expect(glyph).not.toContain('glyph__trace');
    expect(glyph).toContain('<circle cx="8" cy="8" r="6.25" />');
  });
});

describe('first-run polish (#489)', () => {
  it('Load again is a bordered button, and the Teamwork Graph card is hidden only on a fresh site', () => {
    const guide = read(`${COMPONENTS}/FirstRunGuide.jsx`);
    expect(guide).toContain("step.sample.done ? 'btn--sm' : 'btn--primary'");
    const app = read('static/audit/src/App.jsx');
    // Not gated on a run alone: backfill publishes live verdicts and a report error nulls currentRun.
    expect(app).toContain('!(guide.info.loaded && !guide.info.currentRun && !guide.info.sampleKey) && <TeamworkGraphStatus');
    expect(app).not.toContain('{guide.info.currentRun && <TeamworkGraphStatus');
  });
});
