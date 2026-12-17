import { describe, it, expect } from 'vitest';
import { parseFlags, parseVerifyArgs, parseEvalArgs, selectedByOnly, slugify, stamp } from '../tools/lib/args.mjs';
import { computeScorecard, formatMatrix, mapPool } from '../tools/lib/score.mjs';
import { stageOf, costOf, summarizeCalls, recordFetch, withCallLog } from '../tools/lib/telemetry.mjs';
import { pickPhoto, resolveReuse, indexOrder, otherPhotosFor } from '../tools/lib/cases.mjs';
import { formatVerifyReport, formatCaseLine } from '../tools/lib/report.mjs';

describe('tools/lib/args', () => {
  it('parses --k v, --k=v, booleans, --no-x and lists', () => {
    const f = parseFlags(['--a', '1', '--b=two', '--flag', '--no-color', '--only', 'x,y', '--only=z', 'pos'], {
      string: ['b'],
      number: ['a'],
      boolean: ['flag', 'color'],
      list: ['only'],
    });
    expect(f).toEqual({ _: ['pos'], a: 1, b: 'two', flag: true, color: false, only: ['x', 'y', 'z'] });
  });

  it('rejects unknown flags, missing values and bad numbers', () => {
    expect(() => parseFlags(['--nope'], {})).toThrow(/unknown option --nope/);
    expect(() => parseFlags(['--a'], { string: ['a'] })).toThrow(/needs a value/);
    expect(() => parseFlags(['--a', '--b'], { string: ['a', 'b'] })).toThrow(/needs a value/);
    expect(() => parseFlags(['--n', 'abc'], { number: ['n'] })).toThrow(/must be a number/);
  });

  it('keeps values that start with a single dash', () => {
    expect(parseFlags(['--comment', '-1 drip'], { string: ['comment'] }).comment).toBe('-1 drip');
  });

  it('parseVerifyArgs requires before/after/summary unless --case', () => {
    expect(() => parseVerifyArgs(['--before', 'b.jpg'])).toThrow(/missing --after, --summary/);
    const o = parseVerifyArgs(['--before', 'b.jpg', '--after', 'a.jpg', '--summary', 'Leaking tap', '--comment', 'Replaced washer', '--model', 'claude-sonnet-5-5', '--out', 'o/']);
    expect(o).toMatchObject({ before: 'b.jpg', after: 'a.jpg', summary: 'Leaking tap', comment: 'Replaced washer', model: 'claude-sonnet-5-5', out: 'o/', json: false, color: true });
    expect(parseVerifyArgs(['--case', 'fixtures/photos/pass-tile']).case).toBe('fixtures/photos/pass-tile');
    expect(parseVerifyArgs(['--case', 'c', '--other', 'x.jpg,y.jpg', '--other', 'z.jpg']).other).toEqual(['x.jpg', 'y.jpg', 'z.jpg']);
    expect(parseVerifyArgs(['-h']).help).toBe(true);
  });

  it('parseVerifyArgs validates threshold and created', () => {
    const base = ['--before', 'b', '--after', 'a', '--summary', 's'];
    expect(() => parseVerifyArgs([...base, '--threshold', '120'])).toThrow(/0-100/);
    expect(() => parseVerifyArgs([...base, '--created', 'yesterday-ish'])).toThrow(/not a date/);
    expect(parseVerifyArgs([...base, '--threshold', '80', '--created', '2026-12-01T10:00:00Z'])).toMatchObject({ threshold: 80, created: '2026-12-01T10:00:00Z' });
  });

  it('parseEvalArgs defaults and validation', () => {
    expect(parseEvalArgs([])).toMatchObject({ only: [], concurrency: 3, cross: true, png: true, model: null });
    expect(parseEvalArgs(['--only', 'pass-tile,history/0', '--concurrency', '5', '--no-cross', '--no-png'])).toMatchObject({
      only: ['pass-tile', 'history/0'],
      concurrency: 5,
      cross: false,
      png: false,
    });
    expect(() => parseEvalArgs(['--concurrency', '0'])).toThrow(/positive integer/);
    expect(() => parseEvalArgs(['--concurrency', '1.5'])).toThrow(/positive integer/);
  });

  it('selectedByOnly matches names and prefixes', () => {
    expect(selectedByOnly('pass-tile', [])).toBe(true);
    expect(selectedByOnly('history/07', ['history'])).toBe(true);
    expect(selectedByOnly('history/07', ['history/'])).toBe(true);
    expect(selectedByOnly('pass-tile', ['fail'])).toBe(false);
  });

  it('slugify and stamp', () => {
    expect(slugify('Leaking tap in Kitchen #2!')).toBe('leaking-tap-in-kitchen-2');
    expect(slugify('***')).toBe('run');
    expect(stamp(new Date(2026, 11, 17, 9, 5, 3))).toBe('20261217-090503');
  });
});

describe('tools/lib/score', () => {
  const results = [
    { name: 'pass-tile', expected: 'pass', actual: 'pass', ms: 1000, costUsd: 0.1 },
    { name: 'fail-still-broken', expected: 'fail', actual: 'pass', ms: 3000, costUsd: 0.2 },
    { name: 'fail-reused', expected: 'fail', actual: 'fail', ms: 200, costUsd: 0.01 },
    { name: 'uncertain-angle', expected: 'uncertain', actual: 'uncertain', ms: 2000 },
    { name: 'fail-claim', expected: 'fail', actual: 'uncertain', ms: 2000 },
    { name: 'history/01', expected: 'pass', actual: 'fail', ms: 1000 },
    { name: 'broken', expected: 'pass', actual: null, error: 'boom', ms: 5 },
    { name: 'no-expectation', expected: null, actual: 'pass', ms: 800 },
  ];

  it('computes accuracy, confusion matrix and safety lists', () => {
    const c = computeScorecard(results);
    expect(c.total).toBe(8);
    expect(c.scored).toBe(7);
    expect(c.unscored).toBe(1);
    expect(c.correct).toBe(3);
    expect(c.accuracy).toBeCloseTo(3 / 7);
    expect(c.matrix.pass).toEqual({ pass: 1, fail: 1, uncertain: 0, error: 1 });
    expect(c.matrix.fail).toEqual({ pass: 1, fail: 1, uncertain: 1, error: 0 });
    expect(c.matrix.uncertain).toEqual({ pass: 0, fail: 0, uncertain: 1, error: 0 });
    expect(c.errors).toBe(1);
    expect(c.unsafePasses).toEqual(['fail-still-broken']);
    expect(c.missedFails).toEqual(['fail-still-broken', 'fail-claim']);
    expect(c.overCautious).toEqual(['history/01']);
    expect(c.perExpected.fail.recall).toBeCloseTo(1 / 3);
    expect(c.perExpected.pass.recall).toBeCloseTo(1 / 3);
    // errors are excluded from latency
    expect(c.avgMs).toBe(Math.round((1000 + 3000 + 200 + 2000 + 2000 + 1000 + 800) / 7));
    expect(c.maxMs).toBe(3000);
    expect(c.totalCostUsd).toBeCloseTo(0.31);
  });

  it('handles an empty run', () => {
    const c = computeScorecard([]);
    expect(c.accuracy).toBeNull();
    expect(c.avgMs).toBeNull();
    expect(c.perExpected.pass.recall).toBeNull();
  });

  it('formats the matrix with expected rows and actual columns', () => {
    const txt = formatMatrix(computeScorecard(results).matrix);
    const lines = txt.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/pass\s+fail\s+uncertain\s+error/);
    expect(lines[2]).toMatch(/^fail\s+1\s+1\s+1\s+0$/);
  });

  it('mapPool bounds concurrency and keeps order', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapPool([5, 1, 4, 2, 3], 2, async (x) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, x * 2));
      inFlight -= 1;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });
});

describe('tools/lib/telemetry', () => {
  const schemaBody = (props) => ({ model: 'claude-opus-5-5', output_config: { effort: 'high', format: { schema: { properties: props } } }, messages: [{ content: [{ type: 'image' }, { type: 'text' }] }] });

  it('stageOf maps schemas to pipeline steps', () => {
    expect(stageOf(schemaBody({ defectLabel: {} }))).toBe('baseline');
    expect(stageOf(schemaBody({ samePlace: {} }))).toBe('pair');
    expect(stageOf(schemaBody({ defectResolved: {} }))).toBe('compare');
    expect(stageOf(schemaBody({ claimSupported: {} }))).toBe('claim');
    expect(stageOf(null)).toBe('other');
  });

  it('costOf prices known models and returns null otherwise', () => {
    expect(costOf('claude-opus-5-5', { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(24);
    expect(costOf('claude-sonnet-5-5', { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 1e6 })).toBeCloseTo(2.1);
    expect(costOf('mystery-model', { input_tokens: 10 })).toBeNull();
    expect(costOf('claude-opus-5-5', null)).toBeNull();
  });

  it('summarizeCalls totals tokens, cost and stages', () => {
    const s = summarizeCalls([
      { stage: 'pair', ok: true, ms: 100, usage: { input_tokens: 10, output_tokens: 5 }, costUsd: 0.5 },
      { stage: 'pair', ok: false, ms: 50, usage: null, costUsd: null },
      { stage: 'claim', ok: true, ms: 20, usage: { input_tokens: 1, output_tokens: 1 }, costUsd: null },
    ]);
    expect(s).toMatchObject({ calls: 3, ok: 2, failed: 1, inputTokens: 11, outputTokens: 6, ms: 170, costUsd: 0.5, costKnown: false });
    expect(s.byStage.pair).toEqual({ calls: 2, ms: 150, costUsd: 0.5 });
  });

  it('recordFetch logs Anthropic calls per scope and passes the response through untouched', async () => {
    const fake = async () =>
      new Response(JSON.stringify({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 }, content: [] }), { status: 200 });
    const init = { method: 'POST', body: JSON.stringify(schemaBody({ samePlace: {} })) };
    const { result, calls } = await withCallLog(async () => {
      const res = await recordFetch(fake, 'https://api.anthropic.com/v1/messages', init);
      return res.json();
    });
    expect(result.usage.input_tokens).toBe(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ stage: 'pair', ok: true, status: 200, model: 'claude-opus-5-5', effort: 'high', images: 1 });
    expect(calls[0].costUsd).toBeCloseTo((100 * 4 + 20 * 20) / 1e6);
  });

  it('recordFetch ignores non-Anthropic hosts', async () => {
    const { calls } = await withCallLog(() => recordFetch(async () => new Response('x'), 'https://example.test/', {}));
    expect(calls).toHaveLength(0);
  });
});

describe('tools/lib/cases', () => {
  it('pickPhoto finds before/after by base name and extension', () => {
    expect(pickPhoto(['meta.json', 'AFTER.JPG', 'before.png', 'before.txt'], 'before')).toBe('before.png');
    expect(pickPhoto(['meta.json', 'AFTER.JPG'], 'after')).toBe('AFTER.JPG');
    expect(pickPhoto(['meta.json'], 'after')).toBeNull();
  });

  it('resolveReuse borrows after photos and flags incomplete cases', () => {
    const cases = resolveReuse([
      { name: 'history/03', before: '/h3/b.jpg', after: '/h3/a.jpg', meta: { summary: 'x' } },
      { name: 'fail-reused', before: '/r/b.jpg', after: null, meta: { summary: 'y', reuseAfterFrom: 'history/03/' } },
      { name: 'dangling', before: '/d/b.jpg', after: null, meta: { summary: 'z', reuseAfterFrom: 'nope' } },
      { name: 'no-meta', before: '/n/b.jpg', after: '/n/a.jpg', meta: null },
      { name: 'no-summary', before: '/s/b.jpg', after: '/s/a.jpg', meta: {} },
    ]);
    expect(cases[1]).toMatchObject({ after: '/h3/a.jpg', reusedFrom: 'history/03', runnable: true });
    expect(cases[2]).toMatchObject({ runnable: false, error: expect.stringMatching(/nope/) });
    expect(cases[3]).toMatchObject({ runnable: false, error: 'missing meta.json' });
    expect(cases[4]).toMatchObject({ runnable: false, error: 'meta.summary is required' });
  });

  it('indexOrder puts history first and dependencies before dependents', () => {
    const order = indexOrder([
      { name: 'a-live', meta: { reuseAfterFrom: 'z-live' } },
      { name: 'history/02', meta: {} },
      { name: 'z-live', meta: {} },
      { name: 'history/01', meta: { recurrenceOf: 'history/02' } },
    ]);
    expect(order).toEqual(['history/02', 'history/01', 'z-live', 'a-live']);
  });

  it('otherPhotosFor only exposes photos of earlier cases', () => {
    const ph = (h) => ({ ref: { dhash: h } });
    const loaded = new Map([
      ['history/01', { before: ph('aaaaaaaaaaaaaaaa'), after: ph('bbbbbbbbbbbbbbbb') }],
      ['fail-reused', { before: ph('cccccccccccccccc'), after: ph('bbbbbbbbbbbbbbbb') }],
    ]);
    const order = ['history/01', 'fail-reused'];
    expect(otherPhotosFor('history/01', loaded, order)).toEqual([]);
    expect(otherPhotosFor('fail-reused', loaded, order)).toEqual([
      { issueKey: 'history/01', attachmentId: 'history/01#before', dhash: 'aaaaaaaaaaaaaaaa' },
      { issueKey: 'history/01', attachmentId: 'history/01#after', dhash: 'bbbbbbbbbbbbbbbb' },
    ]);
  });
});

describe('tools/lib/report', () => {
  it('formats a no-AI verify report without colour codes', () => {
    const txt = formatVerifyReport(
      {
        input: { summary: 'Leaking tap', model: 'claude-opus-5-5', before: 'b.jpg', after: 'a.jpg' },
        aiAvailable: false,
        baseline: { defectLabel: 'Leaking tap', defectVisible: 'uncertain', analysisError: 'AI analysis unavailable' },
        verdict: { verdict: 'uncertain', confidence: 0, samePlace: 'uncertain', defectResolved: 'uncertain', claimSupported: 'uncertain', reasons: ['AI analysis unavailable'], flags: [{ code: 'no_exif', hard: false, detail: '' }], analysis: { threshold: 70 } },
        timings: { load: 10, baseline: 0, verify: 1, render: 200, total: 211 },
        usage: { calls: 0 },
        files: { evidence: '/tmp/e.png' },
      },
      { color: false },
    );
    expect(txt).not.toMatch(/\u001b\[/);
    expect(txt).toMatch(/AI unavailable/);
    expect(txt).toMatch(/Verdict\s+UNCERTAIN/);
    expect(txt).toMatch(/\[soft\] no_exif/);
    expect(txt).toMatch(/evidence\s+\/tmp\/e\.png/);
  });

  it('formats a case line with a mismatch mark', () => {
    const line = formatCaseLine({ name: 'fail-reused', expected: 'fail', actual: 'pass', confidence: 80, ms: 1500, costUsd: 0.05 }, { color: false });
    expect(line).toMatch(/^✗ fail-reused/);
    expect(line).toMatch(/expected fail/);
    expect(line).toMatch(/PASS/);
  });
});
