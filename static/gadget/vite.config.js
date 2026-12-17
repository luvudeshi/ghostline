import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// `npm run dev:mock` serves the gadget outside Jira with a simulated @forge/bridge (see src/dev/mockBridge.js).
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
    chunkSizeWarningLimit: 900,
  },
}));
