import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Forge Custom UI serves the build from a CDN sub-path, so every asset URL must be relative.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
    // Forge CSP forbids inline scripts; keep the default module script + external assets.
    assetsInlineLimit: 0,
  },
});
