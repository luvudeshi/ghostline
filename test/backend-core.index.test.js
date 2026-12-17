import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import * as index from '../src/index.js';

describe('index.js entry points', () => {
  it('exports a function for every manifest handler', () => {
    const manifest = yaml.load(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
    const handlers = manifest.modules.function.map((f) => f.handler.replace(/^index\./, ''));
    expect(handlers.length).toBeGreaterThan(0);
    for (const h of handlers) expect(typeof index[h], h).toMatch(/function|object/);
  });
});
