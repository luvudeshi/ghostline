// Context panel fixes from regression hunt 7:
//  1. A verified item moved back out of Done is baselined again but keeps its old verdict in storage. The
//     context panel shows the baselined state only: the before photo, the empty after slot and the next
//     step, not the old after photo, answers, reason or certainty.
//  2. A pass whose verified after photo was removed (getState's afterMissing, the Done gate's rule) reads
//     "After photo removed" in the danger tone, as the collapsed lozenge does, with the empty after slot,
//     no answers or certainty, and a next step to capture a new after photo.
// JSX is checked as source here, like the other panel UI tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { screenFor } from '../static/panel/src/lib/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const noComments = (s) => s.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');

describe('ContextView: a reopened item shows the baselined state only', () => {
  const ctx = noComments(src('static/panel/src/components/ContextView.jsx'));

  it('a reopened item with a stored verdict is on the baselined screen', () => {
    const data = {
      state: {
        status: 'baselined',
        baseline: { before: { attachmentId: '10' } },
        verdict: { verdict: 'PASS', after: { attachmentId: '11' } },
        confidence: 95,
      },
      photos: { before: { id: '10' }, after: { id: '11' } },
    };
    expect(screenFor(data)).toBe('baselined');
  });

  it('the old after photo and answers belong to the verdict screen only', () => {
    expect(ctx).toContain("const onVerdict = screen === 'verdict';");
    expect(ctx).toMatch(
      /const afterId = verifying\s*\?\s*\(data\?\.photos\?\.after\?\.id \?\? verdict\?\.after\?\.attachmentId\)\s*:\s*onVerdict && !removed\s*\?\s*verdict\?\.after\?\.attachmentId\s*:\s*null;/,
    );
    expect(ctx).toContain('const answered = onVerdict && !removed ? verdict : null;');
    expect(ctx).not.toContain('const answered = verifying ? null : verdict;');
  });

  it('the reason and certainty follow the answers', () => {
    expect(ctx).toMatch(/const lead = answered \?/);
    expect(ctx).toMatch(/certaintyWord\(confidence\) && answered &&/);
  });
});

describe('ContextView: a removed after photo reads as the collapsed lozenge does', () => {
  const ctx = noComments(src('static/panel/src/components/ContextView.jsx'));
  const gate = src('src/validator/doneGate.js');
  const panel = src('src/resolvers/panel.js');

  it('reads getState’s afterMissing, except while a new after photo is being checked', () => {
    expect(panel).toMatch(/afterMissing: verifiedAfterMissing\(state, issue\)/);
    expect(ctx).toContain('const removed = Boolean(data?.afterMissing) && !verifying;');
  });

  it('uses the collapsed lozenge’s label in the danger tone', () => {
    expect(gate).toContain("{ label: 'After photo removed', type: 'removed' }");
    expect(ctx).toContain("const meta = removed ? { tone: 'danger', label: 'After photo removed' } : statusMeta(shown);");
  });

  it('asks for a new after photo, in the Done gate’s words', () => {
    expect(gate).toContain('Open the Ghostline panel to capture a new after photo.');
    expect(ctx).toMatch(/: removed\s*\?\s*'Open the Ghostline panel to capture a new after photo\.'/);
  });
});
