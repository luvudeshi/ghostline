// CI sanity check: manifest parses, every function handler is exported from src/index.js,
// and every resource path that should exist has a source app.
import { readFileSync, existsSync } from 'node:fs';
import yaml from 'js-yaml';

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
if (bad) process.exit(1);
console.log('manifest OK');
