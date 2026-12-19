import { describe, it, expect } from 'vitest';
import { dropDecided, forgetDecision, markDeciding, markSaved } from '../static/audit/src/lib/reviewDecided.js';

const rows = (...keys) => keys.map((issueKey) => ({ issueKey }));
const keys = (list) => list.map((r) => r.issueKey);

describe('review queue keeps decided items out of a stale load (#156 reload on tab open)', () => {
  it('drops an item decided after the load started, while it is saving and once it is saved', () => {
    const decided = new Map();
    // Load 1 starts (tab opened), then the reviewer approves FAC-2 before it answers.
    markDeciding(decided, 'FAC-2');
    expect(keys(dropDecided(rows('FAC-1', 'FAC-2'), decided, 1))).toEqual(['FAC-1']);
    markSaved(decided, 'FAC-2', 1);
    // Load 1 read the queue before the write: its answer still lists FAC-2.
    expect(keys(dropDecided(rows('FAC-1', 'FAC-2'), decided, 1))).toEqual(['FAC-1']);
    expect(decided.has('FAC-2')).toBe(true);
  });

  it('trusts a load that started after the decision was saved, and forgets the decision', () => {
    const decided = new Map();
    markDeciding(decided, 'FAC-2');
    markSaved(decided, 'FAC-2', 3);
    // An admin moved it back for review later: a fresh load shows it again.
    expect(keys(dropDecided(rows('FAC-1', 'FAC-2'), decided, 4))).toEqual(['FAC-1', 'FAC-2']);
    expect(decided.size).toBe(0);
  });

  it('puts the item back when the decision was not saved', () => {
    const decided = new Map();
    markDeciding(decided, 'FAC-2');
    forgetDecision(decided, 'FAC-2');
    expect(keys(dropDecided(rows('FAC-1', 'FAC-2'), decided, 1))).toEqual(['FAC-1', 'FAC-2']);
  });

  it('returns the rows untouched when nothing was decided', () => {
    const list = rows('FAC-1');
    expect(dropDecided(list, new Map(), 1)).toBe(list);
  });
});
