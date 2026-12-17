import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// `npm run dev:mock` serves the panel outside Jira with a simulated @forge/bridge (see src/dev/mockBridge.js).
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  resolve: {
    alias:
      mode === 'mock'
        ? { '@forge/bridge': fileURLToPath(new URL('./src/dev/mockBridge.js', import.meta.url)) }
        : {},
  },
  // The open sample work items' after photos come from the audit bundle (src/lib/sampleAfter.js); the dev
  // server only serves the app's own folder unless told otherwise. `vite build` bundles them either way.
  server: { fs: { allow: ['.', '../audit/public/sample'] } },
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
}));
