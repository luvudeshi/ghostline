#!/usr/bin/env node
/**
 * Eval harness: runs every fixture case through the real baseline + verify pipeline and scores the
 * verdicts against meta.expected.
 *
 *   node --import ./tools/shims/register.mjs tools/eval.mjs [--only pass-tile,history/0] [--model id] [--concurrency 3]
 *
 * Writes tools/out/eval-<ts>.json (+ evidence PNGs in tools/out/eval-<ts>/). See tools/README.md.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEvalArgs, EVAL_USAGE, selectedByOnly, slugify, stamp } from './lib/args.mjs';
import { loadCases, indexOrder, otherPhotosFor } from './lib/cases.mjs';
import { computeScorecard, formatMatrix, mapPool } from './lib/score.mjs';
import { formatCaseLine, fmtMs, fmtUsd, painter } from './lib/report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_FIXTURES = path.join(REPO_ROOT, 'fixtures', 'photos');
export const DEFAULT_OUT = path.join(HERE, 'out');

function displayPath(p) {
  const rel = path.relative(process.cwd(), p);
  return rel && !rel.startsWith('..') ? rel : p;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseEvalArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n\n${EVAL_USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(EVAL_USAGE);
    return 0;
  }
  if (globalThis.__ghostlineForgeShims !== true) {
    console.error('Run with the Forge shims: node --import ./tools/shims/register.mjs tools/eval.mjs ...');
    return 2;
  }
  const color = opts.color && process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = painter(color);
  const { loadLocalPhoto, runLocalVerify, renderEvidence } = await import('./lib/local.mjs');
  const { hasApiKey, resolveModel } = await import('../src/pipeline/claude.js');

  const root = path.resolve(opts.dir || DEFAULT_FIXTURES);
  const all = await loadCases(root);
  const runnable = all.filter((c) => c.runnable);
  const selected = runnable.filter((c) => selectedByOnly(c.name, opts.only));
  const skipped = all.filter((c) => !c.runnable && selectedByOnly(c.name, opts.only));
  const model = opts.model || resolveModel('live');
  const ai = hasApiKey();

  console.log(paint('bold', `GHOSTLINE eval`) + paint('dim', `  ·  ${displayPath(root)}  ·  model ${model}  ·  concurrency ${opts.concurrency}  ·  AI ${ai ? 'on' : 'off'}`));
  for (const s of skipped) console.log(paint('dim', `  skip ${s.name}: ${s.error}`));
  if (!selected.length) {
    console.log(paint('yellow', `No runnable cases (need before.* + after.* or reuseAfterFrom + meta.json${opts.only.length ? `, matching --only ${opts.only.join(',')}` : ''}).`));
    return 1;
  }
  if (!ai) console.log(paint(['bold', 'yellow'], '  ANTHROPIC_API_KEY not set: forensics only, every case without a hard flag will be "uncertain".'));

  // Load photos once per file. The reuse index needs every case's hashes, not only the selected ones.
  const toLoad = opts.cross ? runnable : selected;
  const byPath = new Map();
  const loadPath = (p) => {
    if (!byPath.has(p)) byPath.set(p, loadLocalPhoto(p, path.basename(p)));
    return byPath.get(p);
  };
  const order = indexOrder(runnable);
  const loaded = new Map();
  const loadErrors = new Map();
  await mapPool(toLoad, 4, async (c) => {
    try {
      const [b, a] = await Promise.all([loadPath(c.before), loadPath(c.after)]);
      loaded.set(c.name, {
        before: { ...b, ref: { ...b.ref, attachmentId: `${c.name}#before` } },
        after: { ...a, ref: { ...a.ref, attachmentId: `${c.name}#after` } },
      });
    } catch (e) {
      loadErrors.set(c.name, `could not read photos: ${e.message}`);
    }
  });

  const runStamp = stamp();
  const outRoot = path.resolve(opts.out || DEFAULT_OUT);
  const pngDir = path.join(outRoot, `eval-${runStamp}`);
  if (opts.png) await mkdir(pngDir, { recursive: true });
  const nameWidth = Math.max(12, ...selected.map((c) => c.name.length));
  const t0 = performance.now();
  console.log('');

  const results = await mapPool(selected, opts.concurrency, async (c) => {
    const m = c.meta || {};
    const base = { name: c.name, expected: m.expected || null, reusedFrom: c.reusedFrom, summary: m.summary, notes: m.notes || null };
    const photos = loaded.get(c.name);
    let r;
    if (!photos) {
      r = { ...base, actual: 'error', error: loadErrors.get(c.name) || 'photos not loaded', ms: null, costUsd: null };
    } else {
      const t = performance.now();
      try {
        const run = await runLocalVerify({
          before: photos.before,
          after: photos.after,
          summary: m.summary,
          description: [m.description, m.assetTag && `Asset: ${m.assetTag}`, m.location && `Location: ${m.location}`].filter(Boolean).join('\n\n'),
          comment: m.resolutionComment || '',
          model,
          threshold: opts.threshold ?? undefined,
          otherPhotos: opts.cross ? otherPhotosFor(c.name, loaded, order) : [],
          issueKey: c.name,
        });
        const v = run.verdict || {};
        let evidence = null;
        if (opts.png) {
          try {
            const png = await renderEvidence({ before: photos.before, after: photos.after, baseline: run.baseline, verdict: v, debug: false });
            evidence = path.join(pngDir, `${slugify(c.name.replace(/\//g, '-'), 60)}.png`);
            await writeFile(evidence, png.evidence);
          } catch (e) {
            evidence = `render failed: ${e.message}`;
          }
        }
        r = {
          ...base,
          actual: v.verdict || 'error',
          error: v.verdict ? null : 'no verdict',
          confidence: v.confidence,
          answers: { samePlace: v.samePlace, defectResolved: v.defectResolved, claimSupported: v.claimSupported },
          flags: v.flags || [],
          reasons: v.reasons || [],
          firstReason: (v.reasons || [])[0] || null,
          baseline: { defectLabel: run.baseline?.defectLabel, defectVisible: run.baseline?.defectVisible, defectBox: run.baseline?.defectBox, analysisError: run.baseline?.analysisError || null },
          analysis: v.analysis || null,
          boxes: { afterRegionBox: v.afterRegionBox || null, remainingDefectBox: v.remainingDefectBox || null },
          ms: Math.round(performance.now() - t),
          timings: run.timings,
          usage: run.usage,
          costUsd: run.usage?.calls ? run.usage.costUsd : null,
          calls: run.calls,
          evidence,
        };
      } catch (e) {
        r = { ...base, actual: 'error', error: e?.message || String(e), ms: Math.round(performance.now() - t), costUsd: null, calls: e?.calls || [] };
      }
    }
    console.log(formatCaseLine(r, { color, nameWidth }));
    return r;
  });

  const wall = Math.round(performance.now() - t0);
  const card = computeScorecard(results);
  const pct = (x) => (x === null ? '-' : `${Math.round(x * 100)}%`);
  console.log('');
  console.log(paint('bold', 'Scorecard'));
  console.log(
    `  accuracy ${paint('bold', pct(card.accuracy))} (${card.correct}/${card.scored} with an expected verdict${card.unscored ? `, ${card.unscored} without` : ''})` +
      `  ·  recall pass ${pct(card.perExpected.pass.recall)} · fail ${pct(card.perExpected.fail.recall)} · uncertain ${pct(card.perExpected.uncertain.recall)}`,
  );
  console.log(formatMatrix(card.matrix).split('\n').map((l) => `  ${l}`).join('\n'));
  const list = (xs) => (xs.length ? xs.join(', ') : 'none');
  console.log(`  ${card.unsafePasses.length ? paint(['bold', 'red'], 'unsafe passes') : 'unsafe passes'}  ${list(card.unsafePasses)}   ${paint('dim', '(PASS where a human expected fail/uncertain)')}`);
  console.log(`  missed fails   ${list(card.missedFails)}`);
  console.log(`  over-cautious  ${list(card.overCautious)}`);
  if (card.errors) console.log(paint('red', `  errors         ${card.errors}`));
  console.log(`  latency avg ${fmtMs(card.avgMs)} · max ${fmtMs(card.maxMs)} · wall ${fmtMs(wall)}  ·  Claude ≈ ${fmtUsd(card.totalCostUsd)}`);

  await mkdir(outRoot, { recursive: true });
  const jsonPath = path.join(outRoot, `eval-${runStamp}.json`);
  const report = {
    tool: 'ghostline eval',
    at: new Date().toISOString(),
    options: { ...opts, dir: root, model },
    aiAvailable: ai,
    wallMs: wall,
    scorecard: card,
    skipped: skipped.map((s) => ({ name: s.name, reason: s.error })),
    cases: results,
  };
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(paint('dim', `\n  ${jsonPath}${opts.png ? `\n  ${pngDir}/` : ''}`));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.stack || e?.message || e);
      process.exit(1);
    },
  );
}
