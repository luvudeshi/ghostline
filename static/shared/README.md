# static/shared: Ghostline design tokens

`ghostline-tokens.css` is the single source of truth for Ghostline's colors (light and dark), type, spacing, radii, elevation, motion and focus ring. The design rationale and per-surface rules are in [docs/design/DESIGN_SYSTEM.md](../../docs/design/DESIGN_SYSTEM.md).

Edit tokens **only here**. Each Custom UI app (`static/panel`, `static/audit`, `static/gadget`, and any later app) gets a generated copy at `src/styles/ghostline-tokens.css`.

## Why a copy and not a relative import

Checked against Vite 8.4 (the version the apps use):

- `vite build` resolves `import '../../shared/ghostline-tokens.css'` from `src/main.jsx` and bundles it.
- The dev server (`npm run dev`, `npm run dev:mock`) answers **403** for that file. `server.fs.allow` defaults to the app's own package root, because the repo root has no workspace config.

You could add `server: { fs: { allow: ['..'] } }` to each `vite.config.js`. Copying is simpler: each app stays self-contained, and Forge only uploads `build/` anyway.

## Wiring an app (one-time, per app)

1. Add pre-scripts to the app's `package.json`. npm runs them automatically before `dev`, `dev:mock` and `build`, so the root `build:ui` script picks them up too.

   ```json
   "scripts": {
     "predev": "node ../shared/sync-tokens.mjs panel",
     "predev:mock": "node ../shared/sync-tokens.mjs panel",
     "prebuild": "node ../shared/sync-tokens.mjs panel",
     "dev": "vite",
     "dev:mock": "vite --mode mock",
     "build": "vite build"
   }
   ```

   Replace `panel` with the app's folder name.

2. Install the fonts. They are self-hosted, because Forge CSP blocks font CDNs.

   ```sh
   npm --prefix static/panel i @fontsource/barlow @fontsource/barlow-condensed
   ```

3. Import the fonts first, then the tokens, then the app styles, in `src/main.jsx`. Then enable the Jira theme.

   ```js
   import '@fontsource/barlow/400.css';
   import '@fontsource/barlow/500.css';
   import '@fontsource/barlow/600.css';
   import '@fontsource/barlow-condensed/500.css';
   import '@fontsource/barlow-condensed/600.css';
   import './styles/ghostline-tokens.css';
   import './styles.css';
   import { view } from '@forge/bridge';

   // Sets html[data-color-mode] and the --ds-* variables. The tokens fall back to prefers-color-scheme if this fails.
   view.theme.enable().catch(() => {});
   ```

   Each weight file covers all subsets through `unicode-range`, so browsers only download the subsets a page uses. Vite emits the `.woff2` files as same-origin assets, which Forge CSP allows. Don't import other weights: the system uses exactly these five.

4. Use tokens in app CSS, never raw hex values:

   ```css
   .verdict--fail { background: var(--gl-fail-bg); color: var(--gl-fail); border-color: var(--gl-fail-border); }
   .photo { border-radius: var(--gl-radius-photo); background: var(--gl-mat); }
   .btn-primary { background: var(--gl-ink-fill); color: var(--gl-on-ink); border-radius: var(--gl-radius-control); }
   ```

   Marks drawn on photos (SVG or canvas) use the `--gl-mark-*` values. They are the same in light and dark mode, because they sit on photo pixels, not on Jira surfaces. In canvas code, read them once with `getComputedStyle(document.documentElement).getPropertyValue('--gl-mark-fail')`.

## Commands

```sh
node static/shared/sync-tokens.mjs           # refresh copies in every app
node static/shared/sync-tokens.mjs audit     # one app
node static/shared/sync-tokens.mjs --check   # CI: exit 1 if any copy is missing or stale
```

Commit the generated copies. Editors can then resolve them, and a fresh clone works before the first `npm run dev`.

## What the token file contains

- Plain custom properties on `:root`, for the light theme.
- Overrides on `html[data-color-mode="dark"]`, which Jira sets after `view.theme.enable()`.
- The same overrides under `@media (prefers-color-scheme: dark)` for `html:not([data-color-mode])`, which covers the local mock and a failed theme bridge.
- A `prefers-reduced-motion` block that sets the duration tokens to 1ms. Animate only with `var(--gl-dur-*)` and motion is turned off everywhere at once.
- A `forced-colors` block.
- A tiny base in `@layer ghostline-base`, written with `:where()`. It sets the body font, the focus-visible ring, tabular numerals in tables and a `.gl-visually-hidden` utility. Unlayered app CSS always wins over it, so there are no specificity fights.
