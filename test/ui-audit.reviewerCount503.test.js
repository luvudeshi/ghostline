// #503 item 16: the audit headline says "need a reviewer" only of work items the review queue really lists.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linksToQueue, reviewerSentence } from '../static/audit/src/lib/reviewerCount.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\s+/g, ' ');
const keys = ['FAC-1', 'FAC-2', 'FAC-3'];
const say = (listed, extra = {}) =>
  reviewerSentence({ count: 3, uncertainKeys: keys, projectKey: 'FAC', queue: { keys: listed, more: false, scope: 'FAC' }, ...extra });

describe('reviewerSentence', () => {
  it('says "need a reviewer" when the queue lists every one of them', () => {
    expect(say([...keys, 'FAC-9'])).toBe('3 more need a reviewer.');
    expect(reviewerSentence({ count: 1, uncertainKeys: ['FAC-1'], projectKey: 'FAC', queue: { keys: ['FAC-1'], scope: '' } })).toBe('1 more needs a reviewer.');
  });

  it('says how many wait when the queue lists only some, or none', () => {
    expect(say(['FAC-1'])).toBe(
      '3 more are marked Needs review. 1 is in the review queue; the other 2 are not, usually because those work items have their own result or have changed since.',
    );
    expect(say(['FAC-1', 'FAC-2'])).toBe(
      '3 more are marked Needs review. 2 are in the review queue; the other one is not, usually because the work item has its own result or has changed since.',
    );
    expect(say(['FAC-9'])).toBe(
      '3 more are marked Needs review. They are not in the review queue, usually because those work items have their own result or have changed since.',
    );
  });

  it('claims nothing about the queue when it is unknown, cut, for another project, or a run is still going', () => {
    const plain = '3 more are marked Needs review.';
    expect(say([], { queue: null })).toBe(plain);
    expect(say(['FAC-1'], { queue: { keys: ['FAC-1'], more: true, scope: 'FAC' } })).toBe(plain);
    expect(say([], { queue: { keys: [], more: false, scope: 'OPS' } })).toBe(plain);
    expect(say(keys, { active: true })).toBe(plain);
    expect(say(keys, { uncertainKeys: ['FAC-1'] })).toBe(plain); // the items and the count disagree
  });

  it('links to the queue unless it says none of the items are in it', () => {
    const link = (listed, more = false) => linksToQueue({ count: 3, uncertainKeys: keys, projectKey: 'FAC', queue: { keys: listed, more, scope: 'FAC' } });
    expect(link(['FAC-9'])).toBe(false);
    expect(link(['FAC-1'])).toBe(true);
    expect(link([], true)).toBe(true);
    expect(linksToQueue({ count: 3, uncertainKeys: keys, projectKey: 'FAC', queue: null })).toBe(true);
  });

  it('says nothing when no audited item is unsure', () => {
    expect(reviewerSentence({ count: 0 })).toBeNull();
  });
});

describe('the page hands the queue to the headline', () => {
  it('passes the listed keys with the project they were loaded for', () => {
    expect(read('static/audit/src/components/ReviewTab.jsx')).toContain('{ keys: queue.map((q) => q.issueKey), more, scope: loadedScope }');
    const app = read('static/audit/src/App.jsx');
    expect(app).toContain('reviewQueue={reviewQueue}');
    expect(app).toContain('onRunFinished={runFinished}');
    expect(read('static/audit/src/components/AuditTab.jsx')).not.toContain('more need a reviewer.`');
  });
});
