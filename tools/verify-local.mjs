#!/usr/bin/env node
/**
 * Run the real Ghostline verification pipeline on two local photos (no Jira, no Forge).
 *
 *   node --import ./tools/shims/register.mjs tools/verify-local.mjs \
 *     --before b.jpg --after a.jpg --summary "Leaking tap in kitchen 2" --comment "Replaced washer"
 *
 * See tools/README.md. Writes evidence.png, debug.png and result.json to tools/out/verify-<ts>/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseVerifyArgs, VERIFY_USAGE, slugify, stamp } from './lib/args.mjs';
import { readCaseDir } from './lib/cases.mjs';
import { formatVerifyReport, painter } from './lib/report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT = path.join(HERE, 'out');

function assertShimmed() {
  // The pipeline imports @forge/api; without the shim it would load the real Forge runtime.
  const hooked = globalThis.__ghostlineForgeShims === true;
  if (!hooked) {
    console.error('Run with the Forge shims: node --import ./tools/shims/register.mjs tools/verify-local.mjs ...');
    process.exit(2);
  }
}

/** Fill before/after/summary/... from a fixture folder; explicit flags win. */
async function applyCase(opts) {
  const c = await readCaseDir(path.resolve(opts.case));
  if (c.error) throw new Error(c.error);
  let after = c.after;
  const other = [...(opts.other || [])];
  const src = c.meta?.reuseAfterFrom;
  if (src) {
    // The source case's after photo is on another issue: index it so the reuse check can fire.
    for (const root of [path.resolve(c.dir, '..'), path.resolve(c.dir, '..', '..')]) {
      const s = await readCaseDir(path.join(root, src));
      if (s.after) {
        if (!after) after = s.after;
        other.push(s.after);
        break;
      }
    }
  }
  const m = c.meta || {};
  return {
    ...opts,
    before: opts.before || c.before,
    after: opts.after || after,
    summary: opts.summary || m.summary || null,
    description: opts.description ?? m.description ?? null,
    comment: opts.comment ?? m.resolutionComment ?? null,
    other,
    expected: m.expected || null,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseVerifyArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n\n${VERIFY_USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(VERIFY_USAGE);
    return 0;
  }
  assertShimmed();
  if (opts.case) opts = await applyCase(opts);
  for (const k of ['before', 'after', 'summary']) {
    if (!opts[k]) {
      console.error(`missing --${k}`);
      return 2;
    }
  }
  const color = opts.color && !opts.json && process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = painter(color);

  // Imported lazily so --help and argument errors don't pay for loading jimp + the pipeline.
  const { loadLocalPhoto, runLocalVerify, renderEvidence } = await import('./lib/local.mjs');

  const tStart = performance.now();
  if (!opts.json) console.error(paint('dim', `loading photos…`));
  const [before, after] = await Promise.all([loadLocalPhoto(path.resolve(opts.before), 'local-before'), loadLocalPhoto(path.resolve(opts.after), 'local-after')]);
  const others = await Promise.all((opts.other || []).map((p, i) => loadLocalPhoto(path.resolve(p), `other-${i + 1}`)));
  const otherPhotos = others.map((o, i) => ({ issueKey: `OTHER-${i + 1}`, attachmentId: o.ref.attachmentId, dhash: o.ref.dhash }));
  const tLoad = Math.round(performance.now() - tStart);
  if (!opts.json) console.error(paint('dim', `running baseline + verify${process.env.ANTHROPIC_API_KEY ? '' : ' (no ANTHROPIC_API_KEY: forensics only)'}…`));

  const run = await runLocalVerify({
    before,
    after,
    summary: opts.summary,
    description: opts.description || '',
    comment: opts.comment || '',
    model: opts.model || undefined,
    threshold: opts.threshold ?? undefined,
    created: opts.created || undefined,
    otherPhotos,
  });

  const tR = performance.now();
  const outDir = path.resolve(opts.out || DEFAULT_OUT, `verify-${stamp()}-${slugify(opts.summary, 32)}`);
  await mkdir(outDir, { recursive: true });
  const files = { evidence: path.join(outDir, 'evidence.png'), debug: path.join(outDir, 'debug.png'), json: path.join(outDir, 'result.json') };
  try {
    const png = await renderEvidence({ before, after, baseline: run.baseline, verdict: run.verdict });
    await writeFile(files.evidence, png.evidence);
    if (png.debug) await writeFile(files.debug, png.debug);
    else files.debug = null;
  } catch (e) {
    console.error(paint('red', `could not render evidence PNG: ${e.message}`));
    files.evidence = null;
    files.debug = null;
  }
  const timings = { load: tLoad, ...run.timings, render: Math.round(performance.now() - tR), total: Math.round(performance.now() - tStart) };

  const result = {
    tool: 'ghostline verify-local',
    at: new Date().toISOString(),
    input: { ...run.input, before: path.resolve(opts.before), after: path.resolve(opts.after), other: (opts.other || []).map((p) => path.resolve(p)), expected: opts.expected || null },
    aiAvailable: run.aiAvailable,
    baseline: run.baseline,
    verdict: run.verdict,
    timings,
    usage: run.usage,
    calls: run.calls,
    files,
  };
  await writeFile(files.json, `${JSON.stringify(result, null, 2)}\n`);

  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(formatVerifyReport(result, { color }));
    if (result.input.expected) {
      const ok = result.input.expected === result.verdict?.verdict;
      console.log(`${ok ? paint('green', '✓') : paint('red', '✗')} expected ${result.input.expected}`);
    }
  }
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
