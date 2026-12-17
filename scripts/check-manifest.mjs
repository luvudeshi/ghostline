// CI sanity check: manifest parses, every function handler is exported from src/index.js,
// and every resource path that should exist has a source app.
import { readFileSync, existsSync } from 'node:fs';
import yaml from 'js-yaml';
import { FullValidationProcessor } from '@forge/manifest';

const m = yaml.load(readFileSync('manifest.yml', 'utf8'));
const src = readFileSync('src/index.js', 'utf8');
let bad = 0;
for (const f of m.modules.function) {
  const [, name] = f.handler.split('.');
  if (!new RegExp(`export\\s+(const|async function|function)\\s+${name}\\b`).test(src)) {
    console.error(`handler ${f.handler} (function ${f.key}) is not exported from src/index.js`);
    bad++;
  }
}
const fnKeys = new Set(m.modules.function.map((f) => f.key));
for (const [mod, entries] of Object.entries(m.modules)) {
  for (const e of entries) {
    for (const ref of [e.function, e.resolver?.function, e.dynamicProperties?.function].filter(Boolean)) {
      if (!fnKeys.has(ref)) { console.error(`${mod}.${e.key} references unknown function ${ref}`); bad++; }
    }
  }
}
for (const r of m.resources) {
  const base = r.path.replace(/\/build$/, '');
  if (!existsSync(base)) { console.error(`resource ${r.key} path ${base} missing`); bad++; }
}
// `resource:<key>;<file>` references (icons, agent prompts) must exist in the resource source.
const resourceBase = new Map(m.resources.map((r) => [r.key, r.path]));
const refs = JSON.stringify(m.modules).match(/resource:[A-Za-z0-9_-]+;[^"\s]+/g) || [];
for (const ref of new Set(refs)) {
  const [, key, file] = ref.match(/^resource:([^;]+);(.+)$/);
  const path = resourceBase.get(key);
  if (!path) { console.error(`${ref} references unknown resource ${key}`); bad++; continue; }
  const src = path.replace(/\/build$/, '');
  const candidates = [`${path}/${file}`, `${src}/public/${file}`, `${src}/${file}`];
  if (!candidates.some((c) => existsSync(c))) { console.error(`${ref}: ${file} not found in ${candidates.join(' | ')}`); bad++; }
}
// Forge's own schema + validators (the same FullValidationProcessor `forge lint` / `forge deploy` run).
try {
  const v = await new FullValidationProcessor({}).process('manifest.yml');
  // static/<app>/build is gitignored and built by `npm --prefix static/<app> run build`; in a clean checkout it
  // does not exist yet. Like validate-manifest-offline.mjs, report that as a warning (only when the app source
  // with a build script exists). Use `node scripts/validate-manifest-offline.mjs --strict-build` before deploy.
  const unbuilt = (e) => {
    const hit = /^missing resource '(static\/[^/']+)\/build' is being referenced/.exec(e.message);
    if (!hit || existsSync(`${hit[1]}/build`) || !existsSync(`${hit[1]}/package.json`)) return false;
    return Boolean(JSON.parse(readFileSync(`${hit[1]}/package.json`, 'utf8')).scripts?.build);
  };
  for (const e of v.errors || []) {
    if (e.level === 'warning') { console.warn(`forge manifest warning (line ${e.line}): ${e.message}`); continue; }
    if (unbuilt(e)) { console.warn(`forge manifest warning (line ${e.line}): ${e.message} (not built yet; gitignored)`); continue; }
    console.error(`forge manifest error (line ${e.line}): ${e.message}`);
    bad++;
  }
  if (!v.success && !(v.errors || []).some((e) => e.level !== 'warning')) { console.error('forge manifest validation failed'); bad++; }
} catch (e) {
  console.error(`forge manifest validation could not run: ${e.message}`);
  bad++;
}
if (bad) process.exit(1);
console.log('manifest OK');
