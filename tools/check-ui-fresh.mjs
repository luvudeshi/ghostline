#!/usr/bin/env node
// Fails when a Custom UI build is older than its sources: manifest.yml serves static/<app>/build, and
// `forge deploy` does not rebuild it, so a stale build ships UI that was never what was tested.
// Usage: node tools/check-ui-fresh.mjs   (run `npm run build:ui` first, then this, then `forge deploy`)
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const APPS = ['panel', 'audit', 'gadget', 'admin'];
const SHARED = [join(root, 'static', 'shared')];

function newest(dir) {
  let best = { t: 0, f: null };
  if (!existsSync(dir)) return best;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'build' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    const r = e.isDirectory() ? newest(p) : { t: statSync(p).mtimeMs, f: p };
    if (r.t > best.t) best = r;
  }
  return best;
}

let stale = 0;
for (const app of APPS) {
  const base = join(root, 'static', app);
  const built = join(base, 'build', 'index.html');
  if (!existsSync(built)) {
    console.error(`✗ ${app}: no build (run npm --prefix static/${app} run build)`);
    stale++;
    continue;
  }
  const builtAt = statSync(built).mtimeMs;
  const src = [newest(join(base, 'src')), newest(join(base, 'public')), ...SHARED.map(newest)].reduce((a, b) => (b.t > a.t ? b : a), { t: 0, f: null });
  if (src.t > builtAt) {
    console.error(`✗ ${app}: ${src.f.slice(root.length + 1)} is newer than build/index.html (run npm --prefix static/${app} run build)`);
    stale++;
  } else console.log(`✓ ${app}: build is current`);
}
process.exit(stale ? 1 : 0);
