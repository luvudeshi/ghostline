// The bundled sample's recurrence pair (history-04 -> live-06) must look like a real recurrence:
// close enough to be linked on the hash alone (no API key in the demo), but not the same picture,
// which Ghostline treats as a recycled photo and never links (pipeline/recurrence.js).
import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dhash, hamming } from '../src/pipeline/hash.js';
import { THRESHOLDS } from '../src/contracts.js';
import { SAMPLE_CASES } from '../tools/sample-cases.mjs';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'static', 'audit', 'public', 'sample');
const hashOf = async (id, which) => dhash(await readFile(path.join(SAMPLE, id, `${which}.jpg`)));

describe('sample recurrence photos', () => {
  for (const c of SAMPLE_CASES.filter((x) => x.meta?.recurrenceOf)) {
    it(`${c.id} before vs ${c.meta.recurrenceOf} after is a hash-level recurrence, not the same picture`, async () => {
      const d = hamming(await hashOf(c.id, 'before'), await hashOf(c.meta.recurrenceOf, 'after'));
      expect(d).toBeGreaterThan(THRESHOLDS.DHASH_IDENTICAL);
      expect(d).toBeLessThanOrEqual(THRESHOLDS.DHASH_REUSED);
    });
  }
});
