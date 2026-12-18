// Live-check work items (tools/live-check, label `ghostline-livecheck`) are excluded from everything
// people browse. Pure helpers, the JQL each query builds, and what that JQL matches under Jira's
// semantics for the multi-value `labels` field (the integration fake implements them like Jira).
import { describe, it, expect } from 'vitest';
import { LIVECHECK_LABEL, NOT_LIVECHECK_JQL } from '../src/contracts.js';
import { hasLivecheckLabel, isLivecheckIssue, excludeLivecheck } from '../src/pipeline/livecheck.js';
import { auditJql } from '../src/jobs/audit.js';
import { reviewQueueJql } from '../src/resolvers/audit.js';
import { fixRateJql } from '../src/resolvers/gadget.js';
import { backfillJql } from '../src/graph/backfill.js';
import { keepDone, DONE_LOOKUP_FIELDS } from '../src/pipeline/recurrence.js';
import { parseJql } from './integration/fakes/jira.js';
import { LIVECHECK_LABEL as TOOL_LABEL } from '../tools/live-check/lib.mjs';

const fail = (msg) => {
  throw new Error(msg);
};
const item = (labels, extra = {}) => ({ key: 'FAC-1', fields: { labels, project: { key: 'FAC' }, status: { statusCategory: { name: 'Done' } }, resolutiondate: new Date().toISOString(), ...extra }, properties: { ghostline: { status: 'uncertain' } } });
const matches = (jql, issue) => parseJql(jql, fail).where(issue);

describe('live-check label', () => {
  it('is the label tools/live-check puts on its work items', () => {
    expect(LIVECHECK_LABEL).toBe('ghostline-livecheck');
    expect(TOOL_LABEL).toBe(LIVECHECK_LABEL);
  });

  it('recognises the label on an issue (strings or {name}, any case), and nothing else', () => {
    expect(isLivecheckIssue(item(['facilities', 'ghostline-livecheck']))).toBe(true);
    expect(isLivecheckIssue(item(['Ghostline-Livecheck']))).toBe(true);
    expect(hasLivecheckLabel([{ name: 'ghostline-livecheck' }])).toBe(true);
    expect(isLivecheckIssue(item([]))).toBe(false);
    expect(isLivecheckIssue(item(['ghostline-livecheck-old', 'ghostline-exempt']))).toBe(false);
    expect(isLivecheckIssue({ key: 'FAC-1', fields: {} })).toBe(false);
    expect(isLivecheckIssue(null)).toBe(false);
  });
});

describe('NOT_LIVECHECK_JQL (Jira semantics for labels)', () => {
  it('keeps unlabelled and otherwise-labelled items and drops live-check items', () => {
    expect(matches(NOT_LIVECHECK_JQL, item([]))).toBe(true);
    expect(matches(NOT_LIVECHECK_JQL, item(['facilities']))).toBe(true);
    expect(matches(NOT_LIVECHECK_JQL, item([LIVECHECK_LABEL]))).toBe(false);
    expect(matches(NOT_LIVECHECK_JQL, item(['facilities', LIVECHECK_LABEL]))).toBe(false);
  });

  it('needs the IS EMPTY branch: NOT IN / != alone never match an item with no labels', () => {
    expect(matches(`labels NOT IN ("${LIVECHECK_LABEL}")`, item([]))).toBe(false);
    expect(matches(`labels != "${LIVECHECK_LABEL}"`, item([]))).toBe(false);
  });
});

describe('excludeLivecheck', () => {
  it('adds the clause before ORDER BY', () => {
    expect(excludeLivecheck('project = "FAC" ORDER BY updated DESC')).toBe(`project = "FAC" AND ${NOT_LIVECHECK_JQL} ORDER BY updated DESC`);
    expect(excludeLivecheck('project = "FAC"')).toBe(`project = "FAC" AND ${NOT_LIVECHECK_JQL}`);
    expect(excludeLivecheck('ORDER BY created')).toBe(`${NOT_LIVECHECK_JQL} ORDER BY created`);
  });

  it('parenthesises a filter with a top-level OR so the exclusion covers all of it', () => {
    const jql = excludeLivecheck('project = "A" OR project = "B" ORDER BY key');
    expect(jql).toBe(`(project = "A" OR project = "B") AND ${NOT_LIVECHECK_JQL} ORDER BY key`);
    expect(matches(jql, item([LIVECHECK_LABEL], { project: { key: 'B' } }))).toBe(false);
    expect(excludeLivecheck('summary ~ "this OR that"')).toBe(`summary ~ "this OR that" AND ${NOT_LIVECHECK_JQL}`);
  });
});

describe('every scan people see excludes live-check items', () => {
  const queries = {
    audit: auditJql('FAC', 90),
    reviewQueue: reviewQueueJql('FAC'),
    reviewQueueAll: reviewQueueJql(null),
    gadgetDone: fixRateJql('FAC', 90).done,
    gadgetActive: fixRateJql('FAC', 90).active,
    ...Object.fromEntries(Object.entries(fixRateJql('FAC', 90).status).map(([k, v]) => [`gadget:${k}`, v])),
    graphBackfill: backfillJql('FAC'),
    graphBackfillAll: backfillJql(),
  };
  for (const [name, jql] of Object.entries(queries)) {
    it(`${name}: ${jql}`, () => {
      expect(jql).toContain(NOT_LIVECHECK_JQL);
      // Parses under the integration fake (the same JQL subset Jira accepts) and keeps ORDER BY last.
      expect(() => parseJql(jql, fail)).not.toThrow();
      expect(jql.indexOf(NOT_LIVECHECK_JQL)).toBeLessThan(jql.includes('ORDER BY') ? jql.indexOf('ORDER BY') : Infinity);
    });
  }

  it('the gadget done query matches a real Done item and not a live-check one', () => {
    const done = fixRateJql('FAC', 90).done;
    expect(matches(done, item(['facilities']))).toBe(true);
    expect(matches(done, item([LIVECHECK_LABEL]))).toBe(false);
  });
});

describe('recurrence sources (keepDone)', () => {
  const done = (labels) => async () => ({ fields: { status: { statusCategory: { key: 'done' } }, resolutiondate: '2026-11-01T00:00:00.000Z', labels } });
  it('drops a live-check work item even when its photo is already in the index', async () => {
    const c = [{ issueKey: 'FAC-3', attachmentId: '7', distance: 6, status: 'pass' }];
    expect(await keepDone(c, { lookup: done([LIVECHECK_LABEL]) })).toEqual([]);
    expect(await keepDone(c, { lookup: done(['facilities']) })).toEqual([{ ...c[0], resolved: '2026-11-01T00:00:00.000Z' }]);
    expect(DONE_LOOKUP_FIELDS).toContain('labels');
  });
});
