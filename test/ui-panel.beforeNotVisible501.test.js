// #501: "the before photo doesn't show the problem" and "Ghostline couldn't find the spot" are two messages.
// Pinned as source: the panel has no DOM harness in CI.
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const view = readFileSync(new URL('../static/panel/src/components/BaselineView.jsx', import.meta.url), 'utf8').replace(/\s+/g, ' ');

it('the before photo screen tells the two cases apart', () => {
  expect(view).toContain("baseline?.defectVisible === 'no' ?");
  expect(view).toContain('The before photo doesn&rsquo;t show this problem, so Ghostline can&rsquo;t verify the fix on its own: a reviewer will decide.');
  expect(view).toContain('Ghostline couldn&rsquo;t find the exact spot in the photo, so it will compare the middle of the photo.');
  expect(view).not.toContain('whole scene');
});
