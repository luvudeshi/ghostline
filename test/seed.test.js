import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseArgs,
  loadCases,
  planSeed,
  adfParagraphs,
  escapeJql,
  existingIssueJql,
} from '../scripts/seed-demo.mjs';

const mk = (name, meta = {}, extra = {}) => ({
  name,
  dir: `/x/${name}`,
  history: name.startsWith('history/') || meta.history === true,
  template: false,
  meta: { summary: `S ${name}`, ...meta },
  before: `/x/${name}/before.jpg`,
  after: `/x/${name}/after.jpg`,
  errors: [],
  ...extra,
});

describe('parseArgs', () => {
  it('defaults', () => {
    expect(parseArgs([])).toMatchObject({ dryRun: false, only: null, historyOnly: false, casesOnly: false, reset: false, bypassLabel: false, waitSeconds: 5 });
  });
  it('parses flags and values', () => {
    const o = parseArgs(['--dry-run', '--only', 'history/03/', '--bypass-label', '--wait=2', '--reset']);
    expect(o).toMatchObject({ dryRun: true, only: 'history/03', bypassLabel: true, waitSeconds: 2, reset: true });
  });
  it('rejects unknown flags, missing values and conflicting filters', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown/);
    expect(() => parseArgs(['--only'])).toThrow(/needs a value/);
    expect(() => parseArgs(['--history-only', '--cases-only'])).toThrow(/exclusive/);
    expect(() => parseArgs(['--wait', '-1'])).toThrow();
  });
});

describe('escapeJql', () => {
  it('escapes backslashes and quotes', () => {
    expect(escapeJql('a "b" \\c')).toBe('a \\"b\\" \\\\c');
  });
  it('builds a phrase search with special chars stripped', () => {
    const jql = existingIssueJql('FAC', 'Leak: pipe "B" (room 3)');
    expect(jql).toBe('project = "FAC" AND labels = ghostline-seed AND summary ~ "\\"Leak pipe B room 3\\""');
  });
});

describe('adfParagraphs', () => {
  it('splits paragraphs and hard breaks', () => {
    const doc = adfParagraphs('one\ntwo\n\nthree');
    expect(doc.type).toBe('doc');
    expect(doc.content).toHaveLength(2);
    expect(doc.content[0].content.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text']);
    expect(doc.content[1].content[0].text).toBe('three');
  });
});

describe('planSeed', () => {
  it('puts recurrence and reuse targets before dependents', () => {
    const cases = [
      mk('a-recurrence', { recurrenceOf: 'z-old' }),
      mk('b-reused', { reuseAfterFrom: 'history/09' }),
      mk('history/09', { reuseAfterFrom: 'history/10', resolutionComment: 'x' }),
      mk('history/10', { resolutionComment: 'x' }),
      mk('z-old', { history: true, resolutionComment: 'x' }),
    ];
    const names = planSeed(cases).map((p) => p.name);
    const idx = (n) => names.indexOf(n);
    expect(names).toHaveLength(5);
    expect(idx('z-old')).toBeLessThan(idx('a-recurrence'));
    expect(idx('history/09')).toBeLessThan(idx('b-reused'));
    expect(idx('history/10')).toBeLessThan(idx('history/09'));
  });
  it('uses the source after photo bytes for reuseAfterFrom', () => {
    const plan = planSeed([mk('history/01'), mk('history/02', { reuseAfterFrom: 'history/01' }, { after: null })]);
    expect(plan.find((p) => p.name === 'history/02').afterFile).toBe('/x/history/01/after.jpg');
  });
  it('--only pulls in dependencies and marks them', () => {
    const plan = planSeed([mk('rec', { recurrenceOf: 'old' }), mk('old', { history: true }), mk('other')], { only: 'rec' });
    expect(plan.map((p) => [p.name, p.dependency])).toEqual([
      ['old', true],
      ['rec', false],
    ]);
  });
  it('filters by kind and reports problems', () => {
    const cases = [mk('live1', { recurrenceOf: 'missing' }), mk('history/01')];
    expect(planSeed(cases, { historyOnly: true }).map((p) => p.name)).toEqual(['history/01']);
    const live = planSeed(cases, { casesOnly: true });
    expect(live.map((p) => p.name)).toEqual(['live1']);
    expect(live[0].problems.join()).toMatch(/not found/);
  });
  it('throws on cycles and unknown --only', () => {
    expect(() => planSeed([mk('a', { reuseAfterFrom: 'b' }), mk('b', { recurrenceOf: 'a' })])).toThrow(/cycle/);
    expect(() => planSeed([mk('a')], { only: 'nope' })).toThrow(/Unknown case/);
  });
});

describe('loadCases', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ghostline-seed-'));
    const write = async (rel, content) => {
      await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await writeFile(path.join(dir, rel), content);
    };
    await write('pass-tile/meta.json', JSON.stringify({ summary: 'Tile', expected: 'pass' }));
    await write('pass-tile/before.JPG', 'b');
    await write('pass-tile/after.jpeg', 'a');
    await write('history/01/meta.json', JSON.stringify({ summary: 'H1', resolutionComment: 'fixed' }));
    await write('history/01/before.png', 'b');
    await write('history/01/after.heic', 'a');
    await write('history/02/meta.json', JSON.stringify({ summary: 'H2', expected: 'maybe' }));
    await write('history/02/before.jpg', 'b');
    await write('_example/meta.json', JSON.stringify({ summary: 'Example' }));
    await write('.hidden/meta.json', '{}');
    await write('README.md', '# readme');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('finds cases, photos and history dirs', async () => {
    const cases = await loadCases(dir);
    expect(cases.map((c) => c.name)).toEqual(['_example', 'history/01', 'history/02', 'pass-tile']);
    const tile = cases.find((c) => c.name === 'pass-tile');
    expect(tile.history).toBe(false);
    expect(path.basename(tile.before)).toBe('before.JPG');
    expect(path.basename(tile.after)).toBe('after.jpeg');
    expect(tile.errors).toEqual([]);
    const h1 = cases.find((c) => c.name === 'history/01');
    expect(h1.history).toBe(true);
    expect(h1.errors).toEqual([]);
  });
  it('records validation errors and templates', async () => {
    const cases = await loadCases(dir);
    const h2 = cases.find((c) => c.name === 'history/02');
    expect(h2.errors.join('|')).toMatch(/expected/);
    expect(h2.errors.join('|')).toMatch(/after photo/);
    expect(h2.errors.join('|')).toMatch(/resolutionComment/);
    const ex = cases.find((c) => c.name === '_example');
    expect(ex.template).toBe(true);
    expect(ex.errors.join()).toMatch(/before photo/);
  });
  it('returns [] for a missing directory', async () => {
    expect(await loadCases(path.join(dir, 'nope'))).toEqual([]);
  });
});
