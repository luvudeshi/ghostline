import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Forge Custom UI serves the build from a CDN sub-path, so every asset URL must be relative.
// `npm run dev:mock` serves the page outside Jira with a simulated @forge/bridge (see src/dev/mockBridge.js).
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  resolve: {
    alias:
      mode === 'mock'
        ? { '@forge/bridge': fileURLToPath(new URL('./src/dev/mockBridge.js', import.meta.url)) }
        : {},
  },
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
    // Forge CSP forbids inline scripts; keep the default module script + external assets.
    assetsInlineLimit: 0,
  },
}));
