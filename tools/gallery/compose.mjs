#!/usr/bin/env node
/**
 * Devpost gallery composer: renders the gallery images in docs/media/gallery/ from the four Custom UI apps in mock
 * mode (sample data only), so they can be re-made after any UI change.
 *
 * For each frame it loads one mock scenario (optionally runs a few clicks), screenshots a region at 2x, then lays the
 * screenshot on the Blueprint ink background (#0B2F4A, faint cyan grid) with a one-line caption in Barlow Condensed
 * (self-hosted from static/<app>/node_modules/@fontsource) and exports a 1800x1200 (3:2) JPEG, quality 88.
 * Frame 00 is the cover: the wordmark, the tagline from docs/DEVPOST.md, and a before/after pair.
 *
 * Usage (from the repo root, after `npm run build:ui` so static/<app>/node_modules exist):
 *   node tools/gallery/compose.mjs [--only 01,03] [--build-dir <dir with mock builds>] [--raw <dir>] [--out <dir>]
 * --build-dir reuses mock builds (e.g. `<smoke out>/.build` from `npm run smoke:ui`); otherwise each app is built
 * with `vite build --mode mock` into a temp dir. --raw keeps the raw 2x screenshots for inspection.
 * Needs Playwright's chromium-headless-shell (see tools/ui-smoke/smoke.mjs). Serves on 127.0.0.1:6183-6186.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { serveDir } from '../ui-smoke/lib/serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const require = createRequire(path.join(ROOT, 'tools/ui-smoke/package.json'));
const { chromium } = require('playwright-core');

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const ONLY = opt('only', '').split(',').filter(Boolean);
const OUT = path.resolve(opt('out', path.join(ROOT, 'docs/media/gallery')));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostline-gallery-'));
const RAW = path.resolve(opt('raw', path.join(TMP, 'raw')));
const PORTS = { panel: 6183, audit: 6184, gadget: 6185, admin: 6186 };
const W = 1800;
const H = 1200;

// ---------------------------------------------------------------- frames, in story (judge) order
// clip: the region of the page to show, in CSS px, or an async (page) => region that measures it from the layout
// (see box() below), so a re-render after a UI change still frames the same thing. clips: several regions shown side
// by side (stack: true shows them one above the other). width: viewport width. Captions are one line each.
const FRAMES = [
  {
    id: '01',
    slug: 'before-photo-baseline',
    app: 'panel',
    query: 'scenario=baselined',
    clip: async (page) => ({ x: 0, y: 0, width: 1280, height: (await box(page, 'section.gl-stack')).bottom + 8 }),
    caption: 'The reporter’s photo becomes the baseline, with the reported problem marked',
  },
  {
    id: '02',
    slug: 'capture-ghost-overlay',
    app: 'panel',
    query: 'scenario=baselined',
    width: 760,
    async run(page) {
      await page.getByRole('button', { name: 'Capture after photo' }).click();
      await page.getByRole('button', { name: /take photo/i }).waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2, null, { timeout: 8000 });
      await page.waitForTimeout(2500); // let the alignment meter read a few frames
    },
    clip: { x: 0, y: 0, width: 760, height: 'content' },
    caption: 'Capture with a ghost: the before photo over the live camera, and an alignment meter',
  },
  {
    id: '03',
    slug: 'verdict-not-fixed',
    app: 'panel',
    // The judge path: the sample work item GHST-18 (the crack by meeting room 3.02) checked with its sample after
    // photo, as in the smoke interaction 'sample after photo through the line-up review'. Same story as frame 05.
    query: 'scenario=sample',
    async run(page) {
      await page.getByRole('button', { name: 'Use the sample after photo' }).click();
      await page.getByRole('button', { name: 'Verify with this photo' }).click();
      await page.getByRole('complementary', { name: 'Sample tour' }).getByText('Not fixed.').waitFor({ timeout: 20000 });
      await page.locator('.gl-verdict-split').waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForTimeout(2500); // let the close-ups decode and any toast go
    },
    // From the panel header (the sample tour strip above it is left out) through the gate note, the actions and the
    // Why card.
    clip: async (page) => {
      const top = (await box(page, 'header.gl-status')).y - 8;
      return { x: 0, y: top, width: 1280, height: (await box(page, '.gl-verdict-split')).bottom + 6 - top };
    },
    caption: 'Not fixed: the crack is still there, and each answer says why',
  },
  {
    id: '04',
    slug: 'verdict-verified-dark',
    app: 'panel',
    query: 'scenario=pass',
    theme: 'dark',
    clip: async (page) => ({ x: 0, y: 0, width: 1280, height: (await box(page, '.gl-verdict-split')).bottom + 6 }),
    caption: 'Verified: same place, problem gone, photo matches the comment (Jira dark mode)',
  },
  {
    id: '05',
    slug: 'done-gate-refusal',
    app: 'audit',
    // Gate on, and the sample after photo already checked on GHST-18 (Still broken), so Jira refuses Done because the
    // photo doesn't show the fix, not because there is no photo.
    query: 'scenario=fresh-loaded&gate=on&live=checked',
    async run(page) {
      await page.getByRole('button', { name: 'Move to Done' }).click();
      await page.getByText(/^Ghostline: Done is blocked because the after photo doesn't show the fix/).waitFor({ timeout: 10000 });
      await page.waitForTimeout(4500); // let any toast go
    },
    // Stacked: the guide's fake-fix photo pair (without the tour line under it) over the last two guide steps: the
    // gate is on, and Jira's refusal of GHST-18. Stacked rather than side by side so the refusal reads at gallery size.
    stack: true,
    clips: [
      async (page) => pad(await box(page, '.guide-specimen__prints'), 14),
      async (page) => {
        const gate = await box(page, 'li.guide-step', { hasText: 'Turn on the Done gate' });
        const block = await box(page, 'li.guide-step', { hasText: 'See the gate block a fake fix' });
        const right = (await box(page, '.guide-refusal')).right + 36; // the text column, not the empty row to the right
        return { x: gate.x - 7, y: gate.y + 8, width: right - gate.x + 7, height: block.bottom - gate.y - 12 };
      },
    ],
    caption: 'The Done gate: Jira refuses to move a work item to Done until the photo shows the fix',
  },
  {
    id: '06',
    slug: 'audit-headline-photo-wall',
    app: 'audit',
    query: 'scenario=done',
    photos: true,
    clip: async (page) => ({ x: 0, y: 0, width: 1280, height: (await box(page, '.wall-section')).bottom + 12 }),
    caption: 'Retroactive audit: how many Done work items still show the problem, with the photos',
  },
  {
    id: '07',
    slug: 'came-back-repair-history',
    app: 'panel',
    query: 'scenario=cameback',
    // The before photo of the spot, and under it the full-width "Came back" row: the earlier fix and the photo that
    // reported it again, and the repair history in the technicians' words with how long each repair held.
    clip: async (page) => {
      const top = (await box(page, '.gl-baseline-split')).y - 8;
      return { x: 0, y: top, width: 1280, height: (await box(page, '.gl-cameback')).bottom + 8 - top };
    },
    caption: 'Came back: every earlier visit to this spot, in the technician’s words, and how long it held',
  },
  {
    id: '08',
    slug: 'dashboard-gadget',
    app: 'gadget',
    query: 'scenario=demo',
    // The whole gadget, through its footer line.
    clip: async (page) => ({ x: 0, y: 0, width: 1280, height: (await box(page, 'footer.fr__foot')).bottom + 12 }),
    caption: 'Dashboard gadget: the real fix rate, from marked Done to verified fixed',
  },
  {
    id: '09',
    slug: 'admin-get-started',
    app: 'admin',
    query: 'scenario=fresh&module=getstarted',
    // The masthead and the whole setup checklist (not the legal links under it).
    clip: async (page) => {
      const head = await box(page, '.app--getstarted .masthead');
      const list = await box(page, 'section#setup');
      const x = Math.min(head.x, list.x) - 16;
      const y = head.y - 8;
      return { x, y, width: Math.max(head.right, list.right) + 16 - x, height: list.bottom + 12 - y };
    },
    caption: 'Get started: a setup checklist and one button that loads a sample project',
  },
];

// ---------------------------------------------------------------- helpers
/** The CSS px box of the first element matching `selector` (optionally with `hasText`), in page coordinates. */
async function box(page, selector, { hasText } = {}) {
  const loc = page.locator(selector, hasText ? { hasText } : {}).first();
  await loc.waitFor({ state: 'visible', timeout: 8000 });
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  const sy = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, 0));
  if (!b) throw new Error(`no box for ${selector}`);
  const r = { x: Math.round(b.x), y: Math.round(b.y + sy), width: Math.round(b.width), height: Math.round(b.height) };
  return { ...r, right: r.x + r.width, bottom: r.y + r.height };
}

const pad = (b, p) => ({ x: b.x - p, y: b.y - p, width: b.width + 2 * p, height: b.height + 2 * p });

function build(app, dir) {
  const appDir = path.join(ROOT, 'static', app);
  const vite = path.join(appDir, 'node_modules', '.bin', 'vite');
  if (!fs.existsSync(vite)) throw new Error(`static/${app}: node_modules missing (run npm run build:ui first)`);
  const outDir = path.join(dir, app);
  const r = spawnSync(vite, ['build', '--mode', 'mock', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: appDir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`static/${app}: mock build failed\n${r.stdout}\n${r.stderr}`);
  return outDir;
}

/** A one-frame MJPEG for Chromium's fake camera: the sample "fixed" after photo of the pipe joint, EXIF removed. */
function fakeCameraFile() {
  const src = fs.readFileSync(path.join(ROOT, 'static/audit/public/sample/history-04/after.jpg'));
  const parts = [src.subarray(0, 2)];
  let i = 2;
  while (i < src.length && src[i] === 0xff) {
    const marker = src[i + 1];
    if (marker === 0xda) break; // start of scan: the rest is image data
    const len = src.readUInt16BE(i + 2);
    if (!(marker >= 0xe1 && marker <= 0xef)) parts.push(src.subarray(i, i + 2 + len)); // drop APP1-APP15 (EXIF etc.)
    i += 2 + len;
  }
  parts.push(src.subarray(i));
  const file = path.join(TMP, 'camera.mjpeg');
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

function fontFace(family, weight) {
  const file = path.join(ROOT, `static/panel/node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`);
  const b64 = fs.readFileSync(file).toString('base64');
  const name = family === 'barlow' ? 'Barlow' : family === 'anton' ? 'Anton' : 'Barlow Condensed';
  return `@font-face{font-family:'${name}';font-weight:${weight};src:url(data:font/woff2;base64,${b64}) format('woff2');}`;
}

const dataUrl = (file, type) => `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;

// The apps' brand (DESIGN_SYSTEM §14): the Anton gradient wordmark and the photo pills, from the shared CSS.
const BRAND_CSS = () => fs.readFileSync(path.join(ROOT, 'static/shared/ghostline-brand.css'), 'utf8');
const WORDMARK = '<span class="gl-wordmark"><span class="gl-wordmark__word">Ghostline</span></span>';

const BASE_CSS = () => `
${fontFace('anton', 400)}${BRAND_CSS()}
${fontFace('barlow-condensed', 500)}${fontFace('barlow-condensed', 600)}${fontFace('barlow-condensed', 700)}${fontFace('barlow', 400)}${fontFace('barlow', 500)}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${W}px;height:${H}px;overflow:hidden}
body{position:relative;color:#fff;font-family:'Barlow',sans-serif;
  background-color:#0B2F4A;
  background-image:
    radial-gradient(ellipse at 80% 0%, rgba(34,184,230,.22), transparent 60%),
    linear-gradient(rgba(143,211,234,.10) 1px, transparent 1px),
    linear-gradient(90deg, rgba(143,211,234,.10) 1px, transparent 1px),
    linear-gradient(rgba(143,211,234,.045) 1px, transparent 1px),
    linear-gradient(90deg, rgba(143,211,234,.045) 1px, transparent 1px);
  background-size:100% 100%, 120px 120px, 120px 120px, 24px 24px, 24px 24px;
  background-position:0 0, -1px -1px, -1px -1px, -1px -1px, -1px -1px;}
.mark{display:flex;align-items:center;gap:14px;font-family:'Barlow Condensed';font-weight:600;letter-spacing:.02em}
.mark img{display:block}
`;

function frameHtml(frame, shots, index, last) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${BASE_CSS()}
.top{position:absolute;left:64px;right:64px;top:44px;height:40px;display:flex;align-items:center;justify-content:space-between}
.top .mark{font-size:30px}
.top .gl-wordmark{--gl-wordmark-size:34px}
.count{font-family:'Barlow Condensed';font-weight:500;font-size:26px;letter-spacing:.12em;color:#8FD3EA}
.stage{position:absolute;left:64px;right:64px;top:112px;bottom:164px;display:flex;align-items:center;justify-content:center;gap:40px}
.stage.stack{flex-direction:column;gap:${STACK_GAP}px}
.stage img{min-width:0;max-width:100%;max-height:100%;display:block;border-radius:10px;
  box-shadow:0 0 0 1px rgba(143,211,234,.45),0 24px 60px rgba(0,0,0,.45),0 0 0 10px rgba(143,211,234,.07)}
.cap{position:absolute;left:64px;right:64px;bottom:52px;height:80px;display:flex;align-items:center;gap:24px}
.cap .rule{width:6px;align-self:stretch;background:#22B8E6;border-radius:3px}
.cap p{font-family:'Barlow Condensed';font-weight:600;font-size:50px;line-height:1.1;white-space:nowrap}
</style></head><body>
<div class="top"><div class="mark"><img src="${ICON}" width="40" height="40" alt="">${WORDMARK}</div><div class="count">${String(index).padStart(2, '0')} / ${String(last).padStart(2, '0')}</div></div>
<div class="stage${frame.stack ? ' stack' : ''}">${shots.length > 1 ? stageRow(shots, frame.stack) : `<img src="${dataUrl(shots[0], 'image/png')}" alt="">`}</div>
<div class="cap"><div class="rule"></div><p>${frame.caption}</p></div>
</body></html>`;
}

const STACK_GAP = 28;

/**
 * Several screenshots in one row (or, with `stack`, one column), scaled alike (same CSS px per screenshot px), as
 * large as the stage allows.
 */
function stageRow(shots, stack = false) {
  const sizes = shots.map((f) => {
    const b = fs.readFileSync(f);
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  });
  const sum = (k) => sizes.reduce((a, s) => a + s[k], 0);
  const max = (k) => Math.max(...sizes.map((s) => s[k]));
  const gaps = (shots.length - 1) * (stack ? STACK_GAP : 40);
  const stageW = W - 128 - (stack ? 0 : gaps);
  const stageH = H - 112 - 164 - (stack ? gaps : 0);
  const k = stack ? Math.min(stageW / max('w'), stageH / sum('h')) : Math.min(stageW / sum('w'), stageH / max('h'));
  return shots.map((f, i) => `<img src="${dataUrl(f, 'image/png')}" width="${Math.floor(sizes[i].w * k)}" height="${Math.floor(sizes[i].h * k)}" alt="">`).join('');
}

function coverHtml(before, after) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${BASE_CSS()}
.wrap{position:absolute;inset:0;padding:96px 96px 88px;display:grid;grid-template-columns:820px 1fr;gap:72px;align-items:center}
.mark{font-size:120px;gap:32px;line-height:1}
.mark img{width:132px;height:132px}
.mark .gl-wordmark{--gl-wordmark-size:136px}
.kicker{margin-top:44px;font-family:'Barlow Condensed';font-weight:600;font-size:44px;letter-spacing:.14em;text-transform:uppercase;color:#22B8E6}
.pitch{margin-top:20px;font-family:'Barlow Condensed';font-weight:600;font-size:74px;line-height:1.08}
.pitch em{font-style:normal;color:#8FD3EA}
.sub{margin-top:36px;font-size:30px;line-height:1.4;color:#C9DCE8;max-width:760px}
.pair{display:flex;flex-direction:column;gap:28px}
.print{position:relative;border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px rgba(143,211,234,.45),0 24px 60px rgba(0,0,0,.45)}
.print img{display:block;width:100%;height:470px;object-fit:cover;object-position:50% 40%}
.tag{position:absolute;left:18px;top:18px;display:inline-flex;align-items:center;gap:10px;font-family:'Barlow';font-weight:600;font-size:26px;padding:6px 18px 6px 14px;border-radius:999px;background:rgba(8,12,18,.86);color:#fff;box-shadow:inset 0 0 0 1.5px var(--pill)}
.tag::before{content:'';width:12px;height:12px;border-radius:50%;background:var(--pill);box-shadow:0 0 10px var(--pill)}
.tag{--pill:#8FDDF5}
.tag.fail{--pill:#FF5C7A}
.tag.fail::before{border-radius:2px}
</style></head><body><div class="wrap">
<div>
  <div class="mark"><img src="${ICON}" alt="">${WORDMARK}</div>
  <div class="kicker">Proof of fix for Jira</div>
  <div class="pitch">“Done” should mean fixed,<br>not <em>“someone said it’s fixed.”</em></div>
  <div class="sub">Claude vision checks the after photo against the before photo, and Jira refuses Done until the fix shows.</div>
</div>
<div class="pair">
  <div class="print"><img src="${dataUrl(before, 'image/png')}" alt=""><span class="tag">Before</span></div>
  <div class="print"><img src="${dataUrl(after, 'image/png')}" alt=""><span class="tag fail">After: not fixed</span></div>
</div>
</div></body></html>`;
}

// The app icon in the thumbnail palette (static/*/public/icon.svg, DESIGN_SYSTEM §14).
const ICON = dataUrl(path.join(ROOT, 'static/panel/public/icon.svg'), 'image/svg+xml');

const DARK_DS_TOKENS = {
  '--ds-surface': '#1f1f21',
  '--ds-surface-sunken': '#18191a',
  '--ds-text': '#cecfd2',
  '--ds-text-subtle': '#a9abaf',
  '--ds-text-subtlest': '#96999e',
  '--ds-border': '#e3e4f21f',
  '--ds-background-neutral': '#ceced912',
  '--ds-background-input': '#242528',
  '--ds-border-input': '#7e8188',
  '--ds-link': '#669df1',
};

async function capture(browser, frame) {
  const ctx = await browser.newContext({ viewport: { width: frame.width || 1280, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const theme = frame.theme || 'light';
  await ctx.addInitScript(
    ({ theme, tokens }) => {
      const apply = () => {
        document.documentElement.dataset.colorMode = theme;
        if (theme === 'dark') for (const [k, v] of Object.entries(tokens)) document.documentElement.style.setProperty(k, v);
      };
      if (document.documentElement) apply();
      else new MutationObserver((_, o) => document.documentElement && (o.disconnect(), apply())).observe(document, { childList: true });
    },
    { theme, tokens: DARK_DS_TOKENS },
  );
  const page = await ctx.newPage();
  try {
    await page.goto(`http://127.0.0.1:${PORTS[frame.app]}/index.html?${frame.query}`, { waitUntil: 'load', timeout: 15000 });
    await page.waitForFunction(() => (document.getElementById('root')?.innerText || '').trim().length > 0, null, { timeout: 8000 });
    await page.waitForTimeout(1500);
    if (frame.run) await frame.run(page);
    if (frame.photos) {
      // Photos load through a throttled resolver: scroll through the page, then wait for every <img> to decode.
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < h; y += 700) {
        await page.evaluate((y) => window.scrollTo(0, y), y);
        await page.waitForTimeout(250);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(6000);
    }
    await page.evaluate(() => document.fonts?.ready);
    await page.waitForTimeout(400);
    const files = [];
    for (const [k, c] of (frame.clips || [frame.clip]).entries()) {
      const clip = typeof c === 'function' ? await c(page) : { ...c };
      if (clip.height === 'content') clip.height = await page.evaluate(() => Math.ceil(document.getElementById('root').getBoundingClientRect().bottom) + 8);
      const file = path.join(RAW, `${frame.id}-${frame.slug}${k ? `-${k + 1}` : ''}.png`);
      await page.screenshot({ path: file, clip, fullPage: true, animations: 'disabled' });
      files.push(file);
    }
    return files;
  } finally {
    await ctx.close();
  }
}

async function render(browser, html, file) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  await page.screenshot({ path: file, type: 'jpeg', quality: 88 });
  await page.close();
  return fs.statSync(file).size;
}

// ---------------------------------------------------------------- main
const buildDir = opt('build-dir', '');
fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
const servers = [];
for (const app of Object.keys(PORTS)) {
  const dir = buildDir ? path.resolve(buildDir, app) : build(app, path.join(TMP, 'build'));
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error(`no mock build at ${dir}`);
  servers.push(await serveDir(dir, PORTS[app]));
}
const browser = await chromium.launch({
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${fakeCameraFile()}`],
});
const want = (id) => !ONLY.length || ONLY.includes(id);
let failed = 0;
try {
  const shots = {};
  for (const frame of FRAMES) {
    if (!want(frame.id)) continue;
    try {
      shots[frame.id] = await capture(browser, frame);
    } catch (e) {
      failed++;
      console.error(`FAIL ${frame.id} ${frame.slug}: ${String(e.message || e).split('\n')[0]}`);
    }
  }
  if (want('00')) {
    // Cover: the before photo and the not-fixed after photo, cut from the baseline and verdict frames.
    // Reduced motion, as in capture(): otherwise the "Still visible" tag fades in about 3 s after load, and a
    // slower machine cuts the cover without it.
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await page.goto(`http://127.0.0.1:${PORTS.panel}/index.html?scenario=fail`, { waitUntil: 'load' });
    await page.locator('.gl-compare-stage .gl-mark-tag').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(2500);
    const after = path.join(RAW, '00-after.png');
    await page.screenshot({ path: after, clip: pad(await box(page, '.gl-compare-stage'), 0) });
    await page.goto(`http://127.0.0.1:${PORTS.panel}/index.html?scenario=baselined`, { waitUntil: 'load' });
    await page.waitForTimeout(2500);
    const before = path.join(RAW, '00-before.png');
    await page.screenshot({ path: before, clip: pad(await box(page, '.gl-baseline-split .gl-photo-frame'), 0) });
    await page.close();
    const size = await render(browser, coverHtml(before, after), path.join(OUT, '00-cover.jpg'));
    console.log(`00-cover.jpg  ${(size / 1024).toFixed(0)} KB`);
  }
  // The counter numbers the frames like their files: 00 is the cover and the last one (after FRAMES) is the
  // architecture diagram, 10-architecture.jpg, so the gallery is 00 to FRAMES.length + 1.
  const last = FRAMES.length + 1;
  for (const [n, frame] of FRAMES.entries()) {
    if (!want(frame.id) || !shots[frame.id]) continue;
    const name = `${frame.id}-${frame.slug}.jpg`;
    const size = await render(browser, frameHtml(frame, shots[frame.id], n + 1, last), path.join(OUT, name));
    console.log(`${name}  ${(size / 1024).toFixed(0)} KB${size > 600 * 1024 ? '  (over 600 KB)' : ''}`);
  }
} finally {
  await browser.close();
  for (const s of servers) s.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`gallery: ${OUT}`);
process.exit(failed ? 1 : 0);
