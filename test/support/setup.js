// Runs before every test file (vitest.config.js setupFiles). The limit for a test or hook that names no
// timeout of its own is stretched when the machine is busy, so a slow run is not reported as a hang.
import { vi } from 'vitest';
import { BASE_TIMEOUT_MS, scaled } from './timing.js';

vi.setConfig({ testTimeout: scaled(BASE_TIMEOUT_MS), hookTimeout: scaled(BASE_TIMEOUT_MS) });
