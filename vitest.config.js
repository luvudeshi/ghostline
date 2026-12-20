import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // One @forge/bridge for every test, whether or not build:ui has installed the UI apps' copies
  // (see test/stubs/forge-bridge.js).
  resolve: { alias: { '@forge/bridge': fileURLToPath(new URL('./test/stubs/forge-bridge.js', import.meta.url)) } },
  test: { include: ['test/**/*.test.js'], environment: 'node', testTimeout: 30000, hookTimeout: 30000 },
});
