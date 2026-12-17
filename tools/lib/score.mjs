/**
 * Pure scorecard maths for tools/eval.mjs.
 */
export const VERDICTS = ['pass', 'fail', 'uncertain'];
export const ACTUALS = [...VERDICTS, 'error'];

/**
 * @param {{name:string, expected?:string|null, actual?:string|null, ms?:number, costUsd?:number|null, error?:string|null}[]} results
 * @returns {{total:number, scored:number, unscored:number, correct:number, accuracy:number|null,
 *   matrix:Record<string,Record<string,number>>, errors:number, unsafePasses:string[], missedFails:string[],
 *   overCautious:string[], avgMs:number|null, maxMs:number|null, totalCostUsd:number, perExpected:Record<string,{n:number, correct:number, recall:number|null}>}}
 */
export function computeScorecard(results = []) {
  const matrix = Object.fromEntries(VERDICTS.map((e) => [e, Object.fromEntries(ACTUALS.map((a) => [a, 0]))]));
  const perExpected = Object.fromEntries(VERDICTS.map((e) => [e, { n: 0, correct: 0, recall: null }]));
  let scored = 0;
  let correct = 0;
  let errors = 0;
  const unsafePasses = [];
  const missedFails = [];
  const overCautious = [];
  const times = [];
  let totalCostUsd = 0;

  for (const r of results) {
    const actual = r.error || !ACTUALS.includes(r.actual) ? 'error' : r.actual;
    if (actual === 'error') errors += 1;
    if (Number.isFinite(r.ms) && actual !== 'error') times.push(r.ms);
    if (Number.isFinite(r.costUsd)) totalCostUsd += r.costUsd;
    const expected = VERDICTS.includes(r.expected) ? r.expected : null;
    if (!expected) continue;
    scored += 1;
    matrix[expected][actual] += 1;
    perExpected[expected].n += 1;
    if (actual === expected) {
      correct += 1;
      perExpected[expected].correct += 1;
    }
    if (actual === 'pass' && expected !== 'pass') unsafePasses.push(r.name);
    if (expected === 'fail' && actual !== 'fail') missedFails.push(r.name);
    if (expected === 'pass' && (actual === 'fail' || actual === 'uncertain')) overCautious.push(r.name);
  }
  for (const v of VERDICTS) {
    const p = perExpected[v];
    p.recall = p.n ? p.correct / p.n : null;
  }
  return {
    total: results.length,
    scored,
    unscored: results.length - scored,
    correct,
    accuracy: scored ? correct / scored : null,
    matrix,
    errors,
    unsafePasses,
    missedFails,
    overCautious,
    avgMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
    maxMs: times.length ? Math.max(...times) : null,
    totalCostUsd,
    perExpected,
  };
}

/** Plain-text confusion matrix (rows = expected, columns = actual). */
export function formatMatrix(matrix) {
  const w = 11;
  const pad = (s) => String(s).padStart(w);
  const lines = [`${'expected \\ got'.padEnd(16)}${ACTUALS.map(pad).join('')}`];
  for (const e of VERDICTS) lines.push(`${e.padEnd(16)}${ACTUALS.map((a) => pad(matrix[e][a])).join('')}`);
  return lines.join('\n');
}

/** Run async `worker(item, index)` over items with at most `limit` in flight; results keep input order. */
export async function mapPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
  return out;
}
