import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { BASE_TIMEOUT_MS } from './test/support/timing.js';

export default defineConfig({
  // One @forge/bridge for every test, whether or not build:ui has installed the UI apps' copies
  // (see test/stubs/forge-bridge.js).
  resolve: { alias: { '@forge/bridge': fileURLToPath(new URL('./test/stubs/forge-bridge.js', import.meta.url)) } },
  test: {
    include: ['test/**/*.test.js'],
    environment: 'node',
    // The limits on an idle machine. test/support/setup.js stretches them, file by file, when the machine
    // is busy (test/README.md).
    testTimeout: BASE_TIMEOUT_MS,
    hookTimeout: BASE_TIMEOUT_MS,
    setupFiles: ['./test/support/setup.js'],
  },
});
