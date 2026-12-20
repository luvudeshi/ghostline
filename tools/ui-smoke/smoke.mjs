#!/usr/bin/env node
/**
 * Headless UI smoke harness for the four Ghostline Custom UI apps (panel, audit, gadget, admin).
 *
 * Builds each app in mock mode (`vite build --mode mock`, @forge/bridge -> src/dev/mockBridge.js) into a temp dir,
 * serves the builds on 127.0.0.1:6173-6176 (so running dev previews on 5173-5176 are untouched), then loads every
 * mock scenario at 1280px and 375px, light and dark (html[data-color-mode]), and fails on:
 *   - console errors / uncaught exceptions (minus the failures a scenario simulates on purpose)
 *   - failed or 4xx/5xx requests for local assets
 *   - an empty #root (no visible text)
 *   - a scenario's key sentence missing from #root (EXPECT_TEXT in lib/apps.mjs)
 *   - horizontal overflow at 375px
 *   - a scenario's layout checks (PAGE_CHECKS in lib/apps.mjs, e.g. the gadget's gap chip inside its track, the
 *     Audit headline's gap label, its gap bars' length and a neutral "0 not fixed")
 *   - axe-core violations of serious/critical impact
 * and runs key interactions (wipe slider keyboard, fake-camera capture, photo upload, audit tabs + review approve,
 * audit gap label and bars at 320-1280px, admin invalid save, gadget edit-mode save, gadget draft chip and periods at 300-1280px).
 *
 * Usage (from the repo root):  npm run smoke:ui -- [--app panel,audit] [--scenario pass] [--quick] [--no-build]
 *                              [--no-axe] [--no-interactions] [--out <dir>] [--concurrency 6] [--verbose]
 * Setup once:                  npm --prefix tools/ui-smoke install
 *                              (needs Playwright's chromium-headless-shell; `npx --prefix tools/ui-smoke playwright-core install chromium-headless-shell`)
 * Exit code 0 = all green, 1 = at least one failure.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { APPS, SETTLE, EXPECTED_CONSOLE, EXPECT_TEXT, INTERACTIONS, PAGE_CHECKS } from './lib/apps.mjs';
import { serveDir } from './lib/serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const onlyApps = opt('app', '').split(',').filter(Boolean);
const onlyScenarios = opt('scenario', '').split(',').filter(Boolean);
const QUICK = flag('quick'); // 1280 light only
const OUT = path.resolve(opt('out', path.join(os.tmpdir(), 'ghostline-ui-smoke')));
const BUILD_DIR = path.join(OUT, '.build');
const CONCURRENCY = Number(opt('concurrency', 6));
const VERBOSE = flag('verbose');
const WIDTHS = QUICK ? [1280] : [1280, 375];
const THEMES = QUICK ? ['light'] : ['light', 'dark'];

const appNames = Object.keys(APPS).filter((a) => !onlyApps.length || onlyApps.includes(a));

/** Approximate Atlassian dark --ds-* tokens (Jira sets these in production; mirrors static/gadget's mock). */
const DARK_DS_TOKENS = {
  '--ds-surface': '#1f1f21',
  '--ds-surface-sunken': '#18191a',
  '--ds-text': '#cecfd2',
  '--ds-text-subtle': '#a9abaf',
  '--ds-text-subtlest': '#96999e',
  '--ds-border': '#e3e4f21f',
  '--ds-background-neutral': '#ceced912',
  '--ds-background-neutral-hovered': '#ceced91f',
  '--ds-background-selected': '#1c2b42',
  '--ds-text-selected': '#669df1',
  '--ds-background-brand-bold': '#669df1',
  '--ds-background-brand-bold-hovered': '#8fb8f6',
  '--ds-text-inverse': '#1f1f21',
  '--ds-link': '#669df1',
  '--ds-background-input': '#242528',
  '--ds-border-input': '#7e8188',
};

/**
 * axe rules reported but not gating. label-content-name-mismatch is tagged experimental in axe-core and flags
 * composite data buttons (name + counts + bar) whose aria-label starts with the visible name but rephrases the counts.
 */
const WARN_RULES = new Set(['label-content-name-mismatch']);
const isFailure = (p) => p.kind !== 'a11y-warn';

// ---------------------------------------------------------------- build + serve
function build(app) {
  const dir = path.join(ROOT, 'static', app);
  const vite = path.join(dir, 'node_modules', '.bin', 'vite');
  if (!fs.existsSync(vite)) throw new Error(`static/${app}: node_modules missing (run npm --prefix static/${app} ci)`);
  const outDir = path.join(BUILD_DIR, app);
  const r = spawnSync(vite, ['build', '--mode', 'mock', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`static/${app}: mock build failed\n${r.stdout}\n${r.stderr}`);
  return outDir;
}

// ---------------------------------------------------------------- per-page checks
function expectedConsole(key) {
  return EXPECTED_CONSOLE[key] || [];
}

/** Open a page with all listeners attached. Returns { page, ctx, problems, finish }. */
async function openPage(browser, { app, query, width, theme, key }) {
  const height = width < 600 ? 812 : 900;
  const ctx = await browser.newContext({
    viewport: { width, height },
    // The screen matches the viewport (headless Chromium otherwise reports 800x600). See the portrait note below.
    screen: { width, height },
    deviceScaleFactor: 1,
    colorScheme: theme,
    reducedMotion: 'reduce', // settle animations so color-contrast is measured on final colors
    permissions: ['camera'],
    hasTouch: width < 600,
    isMobile: false,
  });
  await ctx.addInitScript(
    ({ theme, tokens }) => {
      const apply = () => {
        const root = document.documentElement;
        root.dataset.colorMode = theme;
        if (theme === 'dark') for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
      };
      // Init scripts can run before <html> exists; apply as soon as it does.
      if (document.documentElement) apply();
      else
        new MutationObserver((_, obs) => {
          if (!document.documentElement) return;
          obs.disconnect();
          apply();
        }).observe(document, { childList: true });
    },
    { theme, tokens: DARK_DS_TOKENS },
  );
  if (width < 600) {
    // A phone held upright. isMobile stays off (it would shrink an overflowing page to fit and hide the
    // overflow check), and without it Chromium keeps screen.orientation 'landscape-primary', so the panel's
    // capture flow (useCaptureViewport) would read a landscape phone and shoot the cramped side-rail layout.
    await ctx.addInitScript(() => {
      const proto = window.ScreenOrientation?.prototype;
      if (proto) Object.defineProperty(proto, 'type', { configurable: true, get: () => 'portrait-primary' });
    });
  }
  const page = await ctx.newPage();
  const problems = [];
  const origin = `http://127.0.0.1:${APPS[app].port}`;
  const allowed = expectedConsole(key);
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (allowed.some((re) => re.test(text))) return;
    problems.push({ kind: 'console', detail: text.slice(0, 300) });
  });
  page.on('pageerror', (e) => problems.push({ kind: 'exception', detail: String(e.message || e).slice(0, 300) }));
  page.on('requestfailed', (req) => {
    if (!req.url().startsWith(origin)) return;
    const f = req.failure()?.errorText || '';
    if (/ERR_ABORTED/.test(f) && req.resourceType() === 'media') return;
    problems.push({ kind: 'network', detail: `${f} ${req.url().slice(origin.length)}` });
  });
  page.on('response', (res) => {
    if (res.url().startsWith(origin) && res.status() >= 400) problems.push({ kind: 'network', detail: `${res.status()} ${res.url().slice(origin.length)}` });
  });
  const url = `${origin}/index.html?${query}`;
  return { page, ctx, problems, url };
}

async function waitSettled(page, key) {
  await page.waitForLoadState('load');
  // Wait for the app to render something, then let mock latency / animations finish.
  await page.waitForFunction(() => (document.getElementById('root')?.innerText || '').trim().length > 0, null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(SETTLE[key] ?? SETTLE.default);
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
}

async function checkRoot(page, problems, key) {
  const expect = EXPECT_TEXT[key] || [];
  if (expect.length)
    await page
      .waitForFunction((res) => res.every((r) => new RegExp(r).test(document.getElementById('root')?.innerText || '')), expect.map((re) => re.source), { timeout: 5000 })
      .catch(() => {});
  const txt = await page.evaluate(() => (document.getElementById('root')?.innerText || '').trim());
  if (!txt) problems.push({ kind: 'empty-root', detail: '#root has no visible text' });
  for (const re of expect) if (!re.test(txt)) problems.push({ kind: 'missing-text', detail: `#root does not show ${re}` });
  return txt;
}

async function checkOverflow(page, problems) {
  const r = await page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const sw = Math.max(de.scrollWidth, document.body.scrollWidth);
    if (sw <= vw + 1) return null;
    // Name the outermost elements that stick out past the viewport (skip their descendants).
    const offenders = [];
    for (const el of document.body.querySelectorAll('*')) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.right <= vw + 1) continue;
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.visibility === 'hidden') continue;
      if (offenders.some((o) => o.el.contains(el))) continue;
      // An ancestor that clips horizontally hides the overflow.
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox !== 'visible') {
          clipped = true;
          break;
        }
      }
      if (clipped) continue;
      const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      offenders.push({ el, desc: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls} right=${Math.round(b.right)}` });
      if (offenders.length >= 3) break;
    }
    return { sw, vw, offenders: offenders.map((o) => o.desc) };
  });
  if (r) problems.push({ kind: 'overflow', detail: `scrollWidth ${r.sw} > ${r.vw}: ${r.offenders.join(', ') || '(unknown element)'}` });
}

async function runAxe(page, problems, label = '') {
  const has = await page.evaluate(() => typeof window.axe !== 'undefined');
  if (!has) {
    await page.addScriptTag({ path: AXE_PATH });
    // Finish CSS transitions/animations so color-contrast reads settled colors, not a mid-fade frame.
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}' });
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, {
      resultTypes: ['violations'],
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
      rules: {
        // Forge renders each app inside Jira's page; landmarks/title/lang belong to the host page.
        region: { enabled: false },
        'landmark-one-main': { enabled: false },
        'page-has-heading-one': { enabled: false },
        'document-title': { enabled: false },
        'html-has-lang': { enabled: false },
      },
    });
    return r.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')}${n.any?.[0]?.message ? ` (${n.any[0].message.slice(0, 120)})` : ''}`),
        count: v.nodes.length,
      }));
  });
  for (const v of res) problems.push({ kind: WARN_RULES.has(v.id) ? 'a11y-warn' : 'a11y', detail: `${label ? label + ': ' : ''}${v.id} [${v.impact}] x${v.count}: ${v.help} -> ${v.nodes.join(' | ')}` });
}

// ---------------------------------------------------------------- runners
async function runScenario(browser, job) {
  const { app, scenario, width, theme } = job;
  const key = `${app}:${scenario}`;
  const query = APPS[app].query ? APPS[app].query(scenario) : `scenario=${scenario}`;
  const { page, ctx, problems, url } = await openPage(browser, { app, query, width, theme, key });
  const shot = path.join(OUT, app, `${scenario}-${width}-${theme}.png`);
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 15000 });
    await waitSettled(page, key);
    await checkRoot(page, problems, key);
    if (width < 600) await checkOverflow(page, problems);
    for (const check of PAGE_CHECKS[key] || []) for (const detail of await check(page)) problems.push({ kind: 'layout', detail });
    if (!flag('no-axe')) await runAxe(page, problems);
    await page.screenshot({ path: shot, fullPage: true });
  } catch (e) {
    problems.push({ kind: 'harness', detail: String(e.message || e).split('\n')[0] });
  } finally {
    await ctx.close();
  }
  return { label: `${app} ${scenario} @${width} ${theme}`, app, scenario, width, theme, problems, shot };
}

async function runInteraction(browser, it) {
  const key = `${it.app}:interaction`;
  const { page, ctx, problems, url } = await openPage(browser, { app: it.app, query: it.url, width: 1280, theme: 'light', key });
  const steps = [];
  const slug = it.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const t = {
    step: (s) => steps.push(s),
    shot: (n) => page.screenshot({ path: path.join(OUT, it.app, `interaction-${slug}-${n}.png`), fullPage: true }),
    a11y: (label) => (flag('no-axe') ? null : runAxe(page, problems, label)),
  };
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 15000 });
    await waitSettled(page, `${it.app}:${it.url}`);
    await it.run(page, t);
    await page.waitForTimeout(300);
  } catch (e) {
    problems.push({ kind: 'interaction', detail: String(e.message || e).split('\n')[0].slice(0, 300) });
    await page.screenshot({ path: path.join(OUT, it.app, `interaction-${slug}-FAILED.png`), fullPage: true }).catch(() => {});
  } finally {
    await ctx.close();
  }
  return { label: `${it.app} :: ${it.name}`, app: it.app, problems, steps };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

// ---------------------------------------------------------------- main
const t0 = Date.now();
fs.mkdirSync(OUT, { recursive: true });
for (const a of appNames) fs.mkdirSync(path.join(OUT, a), { recursive: true });

const servers = [];
for (const app of appNames) {
  const dir = flag('no-build') && fs.existsSync(path.join(BUILD_DIR, app, 'index.html')) ? path.join(BUILD_DIR, app) : build(app);
  try {
    servers.push(await serveDir(dir, APPS[app].port));
  } catch (e) {
    console.error(`cannot serve ${app} on 127.0.0.1:${APPS[app].port}: ${e.message}`);
    process.exit(2);
  }
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
} catch (e) {
  console.error(`${e.message.split('\n')[0]}\nInstall the browser once: npx --prefix tools/ui-smoke playwright-core install chromium-headless-shell`);
  for (const s of servers) s.close();
  process.exit(2);
}

const jobs = [];
for (const app of appNames)
  for (const scenario of APPS[app].scenarios.filter((s) => !onlyScenarios.length || onlyScenarios.includes(s)))
    for (const width of WIDTHS) for (const theme of THEMES) jobs.push({ app, scenario, width, theme });

const results = await pool(jobs, CONCURRENCY, (j) => runScenario(browser, j));
const interactions = flag('no-interactions') || onlyScenarios.length ? [] : INTERACTIONS.filter((i) => appNames.includes(i.app));
const iresults = await pool(interactions, Math.min(CONCURRENCY, 4), (it) => runInteraction(browser, it));

await browser.close();
for (const s of servers) s.close();

// ---------------------------------------------------------------- report
const all = [...results, ...iresults];
const failed = all.filter((r) => r.problems.some(isFailure));
const warned = all.filter((r) => r.problems.length && !r.problems.some(isFailure));
const line = '-'.repeat(78);
console.log(`\nGhostline UI smoke  ${jobs.length} scenario loads, ${interactions.length} interactions  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
console.log(line);
for (const app of appNames) {
  const rs = results.filter((r) => r.app === app);
  const bad = rs.filter((r) => r.problems.length);
  const nFail = rs.filter((r) => r.problems.some(isFailure)).length;
  console.log(`${nFail ? 'FAIL' : bad.length ? 'warn' : 'ok  '} ${app.padEnd(7)} ${rs.length - nFail}/${rs.length} loads pass${bad.length > nFail ? ` (${bad.length - nFail} with warnings only)` : ''}`);
  // Collapse identical problems across width/theme variants.
  const grouped = new Map();
  for (const r of bad)
    for (const p of r.problems) {
      const k = `${p.kind}|${p.detail}`;
      if (!grouped.has(k)) grouped.set(k, { p, where: [] });
      grouped.get(k).where.push(`${r.scenario}@${r.width}${r.theme === 'dark' ? 'd' : ''}`);
    }
  for (const { p, where } of grouped.values()) console.log(`       - [${p.kind}] ${p.detail}\n           in ${where.join(', ')}`);
}
console.log(line);
for (const r of iresults) {
  console.log(`${r.problems.some(isFailure) ? 'FAIL' : r.problems.length ? 'warn' : 'ok  '} ${r.label}${r.steps.length && (VERBOSE || !r.problems.length) ? `  (${r.steps.join('; ')})` : ''}`);
  for (const p of r.problems) console.log(`       - [${p.kind}] ${p.detail}`);
}
console.log(line);
console.log(
  `${failed.length ? `FAILED: ${failed.length} of ${all.length} checks` : `PASS: all ${all.length} checks green`}${warned.length ? ` (${warned.length} with warnings)` : ''}   screenshots: ${OUT}`,
);
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(all.map(({ problems, label, steps }) => ({ label, problems, steps })), null, 2));
process.exit(failed.length ? 1 : 0);
