#!/usr/bin/env node
// Offline Forge manifest validation — no `forge login` needed.
//
// Runs the SAME validators `forge lint` / `forge deploy` run locally, programmatically:
//   1. @forge/manifest: JSON-schema validation (ajv, the CLI's manifest-schema.json) plus every manifest
//      validator (modules, function refs, resources, permissions/scopes, entity properties, display
//      conditions, runtime, LLM, product-trigger scopes, agent product-context scopes, CSP/egress deprecations).
//   2. @forge/lint client-side linters over src/** (handler exports, scopes used in code vs manifest,
//      invoke endpoints, storage modules, function timeouts, teamwork-graph, ...). Server-side linters need
//      a login and are skipped.
//   3. Ghostline-specific checks: resource:<key>;<file> icons/prompts exist in the resource SOURCE
//      (static/<app>/public is copied into build/ by vite; build/ is gitignored), rovo:skill dirs + SKILL.md
//      frontmatter name, rovo tool/action references, queue consumers vs src/contracts.js QUEUES.
//
// Custom UI build dirs (static/*/build) are gitignored. If one is missing, validation runs in a temp
// workspace where that build dir is staged from static/<app>/public (+ index.html), and a warning is
// printed. Pass --strict-build to make a missing build dir an error (use right before `forge deploy`).
//
// Usage: node scripts/validate-manifest-offline.mjs [--manifest manifest.yml] [--strict-build] [--no-lint] [--quiet]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestArg = path.resolve(opt('--manifest', path.join(repoRoot, 'manifest.yml')));
const appRoot = path.dirname(manifestArg);
const manifestName = path.basename(manifestArg);
const STRICT_BUILD = flag('--strict-build');
const NO_LINT = flag('--no-lint');
const QUIET = flag('--quiet');

const problems = []; // { level: 'error'|'warning', source, message, line?, column?, reference? }
const add = (level, source, message, extra = {}) => problems.push({ level, source, message, ...extra });
const log = (...a) => { if (!QUIET) console.log(...a); };

// ---------- 0. parse ----------
let raw, manifest;
try {
  raw = fs.readFileSync(manifestArg, 'utf8');
  manifest = yaml.load(raw);
} catch (e) {
  console.error(`✖ cannot read/parse ${manifestArg}: ${e.message}`);
  process.exit(1);
}
const lines = raw.split('\n');
const lineOf = (needle) => {
  const i = lines.findIndex((l) => l.includes(needle));
  return i >= 0 ? i + 1 : undefined;
};
const modules = manifest?.modules ?? {};
const resources = manifest?.resources ?? [];

// ---------- 1. workspace (stage gitignored Custom UI build dirs) ----------
function materialize(tmpRoot, rel) {
  // Make every segment of `rel` a real dir in tmpRoot; every sibling is a symlink to the real repo entry.
  const segs = rel.split('/').filter(Boolean);
  let cur = '';
  for (const seg of segs) {
    const realDir = path.join(appRoot, cur);
    const tmpDir = path.join(tmpRoot, cur);
    for (const entry of fs.existsSync(realDir) ? fs.readdirSync(realDir) : []) {
      const t = path.join(tmpDir, entry);
      if (entry === seg || fs.existsSync(t) || fs.lstatSync(t, { throwIfNoEntry: false })) continue;
      fs.symlinkSync(path.join(realDir, entry), t);
    }
    cur = path.join(cur, seg);
    const t = path.join(tmpRoot, cur);
    if (fs.lstatSync(t, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(t);
    fs.mkdirSync(t, { recursive: true });
  }
  return path.join(tmpRoot, rel);
}

let workDir = appRoot;
const staged = [];
const missingBuilds = resources.filter((r) => r?.path && !fs.existsSync(path.join(appRoot, r.path)));
if (missingBuilds.length) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostline-manifest-'));
  for (const entry of fs.readdirSync(appRoot)) {
    if (!missingBuilds.some((r) => r.path.split('/')[0] === entry)) {
      fs.symlinkSync(path.join(appRoot, entry), path.join(tmpRoot, entry));
    }
  }
  for (const r of missingBuilds) {
    const srcDir = path.join(appRoot, r.path.replace(/\/build\/?$/, ''));
    const isBuild = /\/build\/?$/.test(r.path) && fs.existsSync(srcDir);
    const line = lineOf(`path: ${r.path}`);
    if (!isBuild) {
      add('error', 'resources', `resource '${r.key}': path '${r.path}' does not exist`, { line });
      continue;
    }
    const dest = materialize(tmpRoot, r.path);
    const pub = path.join(srcDir, 'public');
    if (fs.existsSync(pub)) fs.cpSync(pub, dest, { recursive: true });
    if (fs.existsSync(path.join(srcDir, 'index.html'))) fs.copyFileSync(path.join(srcDir, 'index.html'), path.join(dest, 'index.html'));
    staged.push(r.key);
    add(STRICT_BUILD ? 'error' : 'warning', 'resources',
      `resource '${r.key}': ${r.path} not built yet (gitignored). Run \`npm run build:ui\` before \`forge deploy\`.` +
      (fs.existsSync(path.join(srcDir, 'index.html')) ? '' : ` Also: ${path.relative(appRoot, srcDir)}/index.html is missing, so vite cannot build it.`),
      { line });
  }
  workDir = tmpRoot;
  process.on('exit', () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
}

// ---------- 2. @forge/manifest validators (schema + full + extra processors) ----------
const forgeManifest = require('@forge/manifest');
const { ProcessorBuilder, ValidationTypes } = forgeManifest;
const pkgVersion = (entry) => {
  for (let d = path.dirname(entry); d !== path.dirname(d); d = path.dirname(d)) {
    const pj = path.join(d, 'package.json');
    if (fs.existsSync(pj)) return JSON.parse(fs.readFileSync(pj, 'utf8')).version;
  }
  return '?';
};
const manifestVersion = pkgVersion(require.resolve('@forge/manifest'));
const cwd0 = process.cwd();
process.chdir(workDir);
const manifestInWork = path.join(workDir, manifestName);
const runs = [
  ['schema+full', ProcessorBuilder.instance().withValidation(ValidationTypes.FULL)],
  ['full', ProcessorBuilder.instance().withValidation(ValidationTypes.FULL).withoutSchemaValidation()],
  ['product-trigger-scopes', ProcessorBuilder.instance().withValidation(ValidationTypes.PRODUCT_TRIGGER).withoutSchemaValidation()],
  ['agent-product-context', ProcessorBuilder.instance().withValidation(ValidationTypes.AGENT_PRODUCT_CONTEXT).withoutSchemaValidation()],
  ['deprecated-csp', ProcessorBuilder.instance().withValidation(ValidationTypes.DEPRECATED_CSP_METHOD).withoutSchemaValidation()],
  ['deprecated-egress', ProcessorBuilder.instance().withValidation(ValidationTypes.DEPRECATED_EGRESS_PERMISSIONS).withoutSchemaValidation()],
];
for (const [name, builder] of runs) {
  try {
    const res = await builder.withOptions({ deprecatedRuntimes: [] }).build().process(manifestInWork);
    for (const e of res.errors ?? []) {
      add(e.level === 'warning' ? 'warning' : 'error', `@forge/manifest:${name}`, e.message.replaceAll(workDir, '.'), {
        line: e.line, column: e.column, reference: e.reference,
      });
    }
  } catch (e) {
    add('error', `@forge/manifest:${name}`, `validator crashed: ${e.message}`);
  }
}

// ---------- 3. @forge/lint client-side linters (same set `forge lint` runs before its server-side pass) ----------
let lintInfo = 'skipped (--no-lint)';
if (!NO_LINT) {
  let lintPath;
  try { lintPath = require.resolve('@forge/lint'); } catch {
    try {
      const g = execSync('npm root -g', { encoding: 'utf8' }).trim();
      const p = path.join(g, '@forge/cli/node_modules/@forge/lint');
      if (fs.existsSync(p)) lintPath = p;
    } catch { /* ignore */ }
  }
  if (!lintPath) {
    lintInfo = 'unavailable (install devDependency @forge/lint)';
    add('warning', '@forge/lint', 'not installed; code-level lint (handlers, scopes used in code) skipped');
  } else {
    const forgeLint = require(lintPath);
    lintInfo = `@forge/lint ${pkgVersion(require.resolve(lintPath))} (client-side linters)`;
    const files = [];
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory() && f.name !== 'node_modules') walk(p);
        else if (/\.(c|m)?(j|t)sx?$/.test(f.name) && !/\.(test|spec)\./.test(f.name)) files.push(p);
      }
    };
    if (fs.existsSync('src')) walk('src');
    const quietLogger = { info() {}, debug() {}, trace() {}, warn() {}, error() {} };
    const statsigStub = { getDeprecatedRuntimes: async () => [], checkGate: async () => false };
    try {
      const results = await forgeLint.lint(files, manifest, 'development', quietLogger, statsigStub, { linter: { mode: 'client-side' } });
      for (const r of results) {
        const file = path.relative(workDir, path.resolve(r.file));
        for (const e of r.errors) add('error', `@forge/lint:${file}`, e.message, { line: e.line, column: e.column, reference: e.reference });
        for (const e of r.warnings) add('warning', `@forge/lint:${file}`, e.message, { line: e.line, column: e.column, reference: e.reference });
        for (const e of r.approvals ?? []) add('warning', `@forge/lint:${file}`, `[needs approval] ${e.message}`, { line: e.line, column: e.column, reference: e.reference });
      }
    } catch (e) {
      add('error', '@forge/lint', `lint crashed: ${e.message}`);
    }
  }
}
process.chdir(cwd0);

// ---------- 4. Ghostline-specific checks ----------
const resByKey = new Map(resources.map((r) => [r.key, r]));
// 4a. resource:<key>;<file> references must exist in the resource SOURCE (public/ is copied into build/).
const refs = new Set(raw.match(/resource:[A-Za-z0-9_-]+;[^\s"'#]+/g) ?? []);
for (const ref of refs) {
  const [, key, file] = ref.match(/^resource:([^;]+);(.+)$/);
  const line = lineOf(ref);
  const r = resByKey.get(key);
  if (!r) { add('error', 'ghostline:resource-ref', `${ref}: no resource with key '${key}'`, { line }); continue; }
  const isBuild = /\/build\/?$/.test(r.path);
  const src = r.path.replace(/\/build\/?$/, '');
  const inSource = isBuild ? fs.existsSync(path.join(appRoot, src, 'public', file)) : fs.existsSync(path.join(appRoot, r.path, file));
  const inBuild = fs.existsSync(path.join(appRoot, r.path, file));
  if (!inSource && !inBuild) {
    add('error', 'ghostline:resource-ref', `${ref}: '${file}' not found in ${isBuild ? `${src}/public/ (copied into ${r.path}/)` : r.path}`, { line });
  } else if (isBuild && !inSource) {
    add('warning', 'ghostline:resource-ref', `${ref}: '${file}' exists only in gitignored ${r.path}/; put it in ${src}/public/ so clean builds keep it`, { line });
  }
  if (/\.svg$/i.test(file) && inSource) {
    const svg = fs.readFileSync(path.join(appRoot, isBuild ? path.join(src, 'public') : r.path, file), 'utf8');
    if (!/<svg[\s>]/.test(svg)) add('error', 'ghostline:resource-ref', `${ref}: file is not an SVG`, { line });
  }
}

// 4b. function handlers exported from src/<file>.js (fallback when @forge/lint is unavailable; cheap anyway).
for (const f of modules.function ?? []) {
  const [file, name] = String(f.handler ?? '').split('.');
  const p = ['js', 'mjs', 'ts'].map((ext) => path.join(appRoot, 'src', `${file}.${ext}`)).find((c) => fs.existsSync(c));
  const line = lineOf(`handler: ${f.handler}`);
  if (!p) { add('error', 'ghostline:handler', `function '${f.key}': src/${file}.js not found`, { line }); continue; }
  const code = fs.readFileSync(p, 'utf8');
  const direct = new RegExp(`export\\s+(?:const|let|var|async\\s+function\\*?|function\\*?|class)\\s+${name}\\b`).test(code);
  const listed = [...code.matchAll(/export\s*\{([^}]*)\}/g)].some((m) =>
    m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).includes(name));
  if (!direct && !listed) add('error', 'ghostline:handler', `function '${f.key}': handler ${f.handler} is not exported from ${path.relative(appRoot, p)}`, { line });
}

// 4c. Rovo wiring: actions referenced by rovo:agent / rovo:mcp / rovo:skill exist; skill dirs + SKILL.md.
const actionKeys = new Set((modules.action ?? []).map((a) => a.key));
const skillKeys = new Set((modules['rovo:skill'] ?? []).map((s) => s.key));
for (const a of modules['rovo:agent'] ?? []) {
  for (const k of a.actions ?? []) if (!actionKeys.has(k)) add('error', 'ghostline:rovo', `rovo:agent '${a.key}' lists unknown action '${k}'`, { line: lineOf(`- ${k}`) });
  for (const k of a.skills ?? []) if (!skillKeys.has(k)) add('error', 'ghostline:rovo', `rovo:agent '${a.key}' lists unknown rovo:skill '${k}'`, { line: lineOf(`- ${k}`) });
}
for (const m of modules['rovo:mcp'] ?? []) {
  for (const k of m.tools ?? []) if (!actionKeys.has(k)) add('error', 'ghostline:rovo', `rovo:mcp '${m.key}' lists unknown action '${k}'`, { line: lineOf(`- ${k}`) });
}
if ((modules['rovo:mcp'] ?? []).length > 1) add('error', 'ghostline:rovo', 'only one rovo:mcp module is allowed per app');
for (const s of modules['rovo:skill'] ?? []) {
  for (const k of s.dependencies?.tools ?? []) if (!actionKeys.has(k)) add('error', 'ghostline:rovo', `rovo:skill '${s.key}' depends on unknown action '${k}'`);
  const dir = s.source?.dir;
  if (!dir) continue;
  const md = path.join(appRoot, dir, 'SKILL.md');
  if (!fs.existsSync(md)) { add('error', 'ghostline:rovo', `rovo:skill '${s.key}': ${dir}/SKILL.md not found`, { line: lineOf(`dir: ${dir}`) }); continue; }
  const fm = fs.readFileSync(md, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const meta = fm ? yaml.load(fm[1]) : null;
  if (!meta?.name) add('error', 'ghostline:rovo', `rovo:skill '${s.key}': ${dir}/SKILL.md has no frontmatter 'name'`);
  else if (meta.name !== path.basename(dir)) add('error', 'ghostline:rovo', `rovo:skill '${s.key}': SKILL.md name '${meta.name}' must equal dir name '${path.basename(dir)}'`);
  if (!meta?.description) add('error', 'ghostline:rovo', `rovo:skill '${s.key}': ${dir}/SKILL.md has no frontmatter 'description'`);
}

// 4d. Queues in src/contracts.js each have a consumer, and every consumer queue is a known queue.
const contracts = path.join(appRoot, 'src/contracts.js');
if (fs.existsSync(contracts)) {
  const block = fs.readFileSync(contracts, 'utf8').match(/export const QUEUES\s*=\s*\{([\s\S]*?)\}/);
  const queues = new Set([...(block?.[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]));
  const consumed = new Set((modules.consumer ?? []).map((c) => c.queue));
  for (const q of queues) if (!consumed.has(q)) add('error', 'ghostline:queues', `queue '${q}' (src/contracts.js QUEUES) has no consumer module`);
  for (const q of consumed) if (queues.size && !queues.has(q)) add('warning', 'ghostline:queues', `consumer queue '${q}' is not in src/contracts.js QUEUES`, { line: lineOf(`queue: ${q}`) });
}

// 4e. Every Custom UI build dir referenced by resources is produced by `npm run build:ui`.
const pkgPath = path.join(appRoot, 'package.json');
if (fs.existsSync(pkgPath)) {
  const buildUi = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts?.['build:ui'] ?? '';
  for (const r of resources) {
    if (!/\/build\/?$/.test(r.path ?? '')) continue;
    const src = r.path.replace(/\/build\/?$/, '');
    if (!buildUi.includes(`--prefix ${src} run build`)) {
      add('warning', 'ghostline:build-ui', `resource '${r.key}': package.json "build:ui" does not build ${src}, so ${r.path} will be stale/missing at deploy`, { line: lineOf(`path: ${r.path}`) });
    }
  }
}

// ---------- report ----------
const seen = new Set();
const uniq = problems.filter((p) => {
  const k = `${p.level}|${p.line ?? ''}|${p.message}`;
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});
const errors = uniq.filter((p) => p.level === 'error');
const warnings = uniq.filter((p) => p.level === 'warning');
const fmt = (p) => `  ${p.level === 'error' ? '✖' : '⚠'} ${manifestName}${p.line ? `:${p.line}${p.column ? `:${p.column}` : ''}` : ''}  ${p.message}  [${p.source}${p.reference ? ` ${p.reference}` : ''}]`;

log(`Offline Forge manifest validation: ${path.relative(cwd0, manifestArg) || manifestArg}`);
log(`  validators: @forge/manifest ${manifestVersion} (schema + full) · ${lintInfo} · ghostline checks`);
if (staged.length) log(`  staged unbuilt Custom UI resources from public/: ${staged.join(', ')}`);
for (const p of [...errors, ...warnings]) (p.level === 'error' ? console.error : console.log)(fmt(p));
if (errors.length) {
  console.error(`\n✖ ${errors.length} error(s), ${warnings.length} warning(s) — fix before \`forge deploy\`.`);
  process.exit(1);
}
log(`\n✔ manifest OK (${warnings.length} warning(s)). Note: server-side lint (egress/scope approvals) still runs at deploy.`);
