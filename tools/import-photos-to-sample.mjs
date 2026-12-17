#!/usr/bin/env node
/**
 * Copies the real demo photos (fixtures/photos/<case>/ and fixtures/photos/history/<nn>/, the same
 * layout scripts/seed-demo.mjs reads) into the audit Custom UI bundle for the one-click
 * "Load sample data" installer, replacing the procedural placeholders.
 *
 *   node tools/import-photos-to-sample.mjs [--dir fixtures/photos] [--out static/audit/public/sample] [--dry-run]
 *
 * - Downscales to <= 1600 px on the long edge and re-encodes as JPEG <= 300 KB (one browser invoke
 *   call carries one photo; invoke payloads are capped at 500 KB). EXIF orientation is applied.
 * - meta.reuseAfterFrom cases get the SAME output bytes as the source case's after photo, so the
 *   reused-photo forensics still fire.
 * - Case ids: "history/01" -> "history-01"; reuseAfterFrom / recurrenceOf are rewritten to match.
 * - Template (_*) and invalid cases are skipped with a warning. HEIC is not supported by jimp:
 *   convert those to JPEG first.
 * - Writes sample/manifest.json with source "photos". If no usable case exists, nothing is changed
 *   (the placeholders stay).
 */
import { mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp, JimpMime } from 'jimp';
import { loadCases, DEFAULT_PHOTOS_DIR } from '../scripts/seed-demo.mjs';
import { buildManifest } from './make-sample-placeholders.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
export const DEFAULT_OUT = path.join(REPO, 'static', 'audit', 'public', 'sample');
export const MAX_EDGE = 1600;
export const MAX_BYTES = 300 * 1024;

export const caseIdFor = (name) =>
  String(name)
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const scenarioFor = (meta, kind) => {
  if (meta.reuseAfterFrom) return 'reused';
  if (meta.recurrenceOf && kind === 'live') return 'recurrence';
  return meta.scenario || meta.expected || null;
};

/** Pure: seed-demo cases -> sample cases (ids, kinds, rewritten references). Exported for tests. */
export function toSampleCases(cases) {
  const usable = cases.filter((c) => !c.template && c.errors.length === 0);
  const idOf = new Map(usable.map((c) => [c.name, caseIdFor(c.name)]));
  return usable.map((c) => {
    const kind = c.history ? 'history' : 'live';
    const meta = { ...c.meta, history: kind === 'history' };
    delete meta.notes;
    for (const ref of ['reuseAfterFrom', 'recurrenceOf']) {
      if (meta[ref]) {
        const target = idOf.get(String(meta[ref]).replace(/\/+$/, ''));
        if (target) meta[ref] = target;
        else delete meta[ref];
      }
    }
    return { id: idOf.get(c.name), name: c.name, kind, scenario: scenarioFor(meta, kind), meta, beforeFile: c.before, afterFile: c.after };
  });
}

export async function toSampleJpeg(file, { maxEdge = MAX_EDGE, maxBytes = MAX_BYTES } = {}) {
  if (/\.heic$/i.test(file)) throw new Error(`${path.basename(file)}: HEIC is not supported, convert it to JPEG first`);
  const img = await Jimp.fromBuffer(await readFile(file));
  let edge = Math.min(maxEdge, Math.max(img.bitmap.width, img.bitmap.height));
  for (let attempt = 0; attempt < 4; attempt++) {
    const copy = img.clone();
    const s = edge / Math.max(copy.bitmap.width, copy.bitmap.height);
    if (s < 1) copy.resize({ w: Math.round(copy.bitmap.width * s), h: Math.round(copy.bitmap.height * s) });
    for (const quality of [85, 78, 70, 62, 55]) {
      const buf = await copy.getBuffer(JimpMime.jpeg, { quality });
      if (buf.length <= maxBytes) return buf;
    }
    edge = Math.round(edge * 0.8);
  }
  throw new Error(`${path.basename(file)}: could not get under ${Math.round(maxBytes / 1024)} KB`);
}

export async function importPhotos({ dir = DEFAULT_PHOTOS_DIR, out = DEFAULT_OUT, dryRun = false, log = console.log } = {}) {
  const raw = await loadCases(dir);
  for (const c of raw) {
    if (c.template) continue;
    for (const e of c.errors) log(`skip ${c.name}: ${e}`);
  }
  const cases = toSampleCases(raw);
  if (!cases.length) {
    log(`No usable cases in ${path.relative(REPO, dir) || dir}; keeping the existing sample set.`);
    return null;
  }
  if (dryRun) {
    for (const c of cases) log(`${c.id.padEnd(14)} ${c.kind.padEnd(8)} ${c.scenario ?? ''}  ${c.meta.summary}`);
    return buildManifest(cases, { source: 'photos' });
  }
  await mkdir(out, { recursive: true });
  for (const e of await readdir(out).catch(() => [])) {
    if (e !== 'manifest.json') await rm(path.join(out, e), { recursive: true, force: true });
  }
  const afterBytes = new Map();
  const files = {};
  const ordered = [...cases.filter((c) => !c.meta.reuseAfterFrom), ...cases.filter((c) => c.meta.reuseAfterFrom)];
  for (const c of ordered) {
    await mkdir(path.join(out, c.id), { recursive: true });
    await writeFile(path.join(out, c.id, 'before.jpg'), await toSampleJpeg(c.beforeFile));
    let after = null;
    if (c.meta.reuseAfterFrom) after = afterBytes.get(c.meta.reuseAfterFrom) ?? null;
    else if (c.afterFile) after = await toSampleJpeg(c.afterFile);
    if (after) {
      afterBytes.set(c.id, after);
      await writeFile(path.join(out, c.id, 'after.jpg'), after);
    }
    files[c.id] = { after: after ? undefined : null };
    log(`${c.id}: ${c.kind}${after ? '' : ' (no after photo)'}`);
  }
  const manifest = buildManifest(cases, { source: 'photos', files });
  await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  log(`Imported ${cases.length} cases into ${path.relative(REPO, out)}. Rebuild the audit UI: npm --prefix static/audit run build`);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  importPhotos({
    dir: opt('--dir') ? path.resolve(opt('--dir')) : DEFAULT_PHOTOS_DIR,
    out: opt('--out') ? path.resolve(opt('--out')) : DEFAULT_OUT,
    dryRun: args.includes('--dry-run'),
  }).catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}
