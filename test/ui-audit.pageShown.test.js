import { describe, it, expect } from 'vitest';
import { onPageShown } from '../static/audit/src/lib/pageShown.js';

function fakeDoc() {
  const listeners = new Set();
  return {
    visibilityState: 'visible',
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => type === 'visibilitychange' && listeners.delete(fn),
    fire(state) {
      this.visibilityState = state;
      for (const fn of listeners) fn();
    },
    get count() {
      return listeners.size;
    },
  };
}

describe('audit page reloads when the user comes back to the tab (QA sweep 2)', () => {
  it('fires when the page becomes visible, not when it is hidden', () => {
    const doc = fakeDoc();
    let calls = 0;
    let t = 0;
    onPageShown(doc, () => (calls += 1), { now: () => t });
    doc.fire('hidden');
    expect(calls).toBe(0);
    t = 10000;
    doc.fire('visible');
    expect(calls).toBe(1);
  });

  it('fires at most once per gap, so quick tab flips do not stack reloads', () => {
    const doc = fakeDoc();
    let calls = 0;
    let t = 10000;
    onPageShown(doc, () => (calls += 1), { minGapMs: 3000, now: () => t });
    doc.fire('visible');
    t += 1000;
    doc.fire('visible');
    expect(calls).toBe(1);
    t += 3000;
    doc.fire('visible');
    expect(calls).toBe(2);
  });

  it('the returned function removes the listener; a missing document is a no-op', () => {
    const doc = fakeDoc();
    const off = onPageShown(doc, () => {});
    expect(doc.count).toBe(1);
    off();
    expect(doc.count).toBe(0);
    expect(() => onPageShown(undefined, () => {})()).not.toThrow();
  });
});
