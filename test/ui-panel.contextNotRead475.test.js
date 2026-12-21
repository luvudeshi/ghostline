// #475 (from the fresh-install report #474): on a fresh site the work item's sidebar (the `jira:issueContext` module, titled "Ghostline") said
// "Reading before photo" and "…when you open the Ghostline panel" while nothing was reading: that view never
// starts a read, only the `jira:issuePanel` module ("Ghostline proof of fix") does. A person who waited in the
// sidebar waited forever. The sidebar now says the photo is not read yet and names the panel by its Jira title.
// JSX is checked as source here, like the other panel UI tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { STATUS_META, screenFor, statusMeta } from '../static/panel/src/lib/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const noComments = (s) => s.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');

describe('ContextView: a before photo nobody has read is not "Reading"', () => {
  const ctx = noComments(src('static/panel/src/components/ContextView.jsx'));
  const app = noComments(src('static/panel/src/App.jsx'));
  const manifest = src('manifest.yml');

  it('the reason: the issue-context view never starts a read', () => {
    expect(app).toContain('const isContextView = moduleKey === CONTEXT_MODULE_KEY;');
    expect(app).toContain('const panelEffects = contextReady && !isContextView;');
  });

  it('a photo with no read running is "needs-baseline"; a running read is "baselining"', () => {
    const now = Date.now();
    expect(screenFor({ state: null, photos: { before: { id: '10' } }, job: null }, now)).toBe('needs-baseline');
    const running = { kind: 'baseline', state: 'running', updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString() };
    expect(screenFor({ state: null, photos: { before: { id: '10' } }, job: running }, now)).toBe('baselining');
  });

  it('only a running read shows "Reading before photo"', () => {
    expect(ctx).toContain("const shown = screen === 'baselining' ? 'analysing' : screen === 'needs-baseline' ? 'not_read_yet' : status;");
    expect(ctx).not.toContain("screen === 'needs-baseline' || screen === 'baselining' ? 'analysing'");
    expect(STATUS_META.analysing.label).toBe('Reading before photo');
  });

  it('the unread photo has a status of its own, in the neutral tone of a step that waits on a person', () => {
    expect(STATUS_META.not_read_yet).toEqual({
      tone: 'neutral',
      label: 'Before photo not read yet',
      title: 'The before photo is not read yet',
    });
    expect(statusMeta('not_read_yet')).toBe(STATUS_META.not_read_yet);
    expect(ctx).toContain("const waitingOnPerson = screen === 'baselined' || screen === 'empty' || screen === 'needs-baseline';");
  });

  it('the next step names the panel by its Jira title, and says this summary does not start the check', () => {
    const panelTitle = manifest.match(/jira:issuePanel:\s*\n\s*- key: ghostline-panel[\s\S]*?\n\s*title: (.+)\n/)?.[1]?.trim();
    const contextTitle = manifest.match(/jira:issueContext:\s*\n\s*- key: ghostline-status[\s\S]*?\n\s*title: (.+)\n/)?.[1]?.trim();
    expect(panelTitle).toBe('Ghostline proof of fix');
    expect(contextTitle).toBe('Ghostline');
    expect(ctx).toContain(
      `? "Open the ${panelTitle} panel on this work item to read the before photo. This summary doesn't start the check."`,
    );
    expect(ctx).not.toContain('Ghostline reads the before photo when you open the Ghostline panel.');
  });
});
