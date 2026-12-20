// #417: the verdict screen never presents the before photo as the after photo, and a malformed close-up box keeps
// the close-up pair even. VerdictCard and ComparedCrops are JSX, so they are checked as source, like other UI tests;
// the crop geometry is checked through lib/closeups.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fitCrop } from '../static/panel/src/lib/closeups.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const card = readFileSync(path.join(ROOT, 'static/panel/src/components/VerdictCard.jsx'), 'utf8');
const crops = readFileSync(path.join(ROOT, 'static/panel/src/components/ComparedCrops.jsx'), 'utf8');

describe('VerdictCard: an after photo that is gone or could not be loaded', () => {
  it('captions the stage as the before photo and says why', () => {
    expect(card).toMatch(/const afterUnavailable = Boolean\(afterId\) && !afterPhoto\.image && !afterPhoto\.loading;/);
    expect(card).toContain("'Before photo. The after photo was removed from this work item.'");
    expect(card).toContain("'Before photo. The after photo couldn’t be loaded.'");
    expect(card).toMatch(/<CompareStage[\s\S]*?caption=\{heroCaption\}/);
  });

  it('offers no After photo / Wipe / Ghost modes for a pair that cannot be compared', () => {
    expect(card).toMatch(/expectCompare=\{!afterUnavailable && /);
  });
});

describe('ComparedCrops: a malformed box', () => {
  it('trims the crop to the pair shape before falling back to the whole crop', () => {
    expect(crops).toContain('fitCrop(crops.before, crops.reportedBox, aspect) || fitCrop(crops.before, null, aspect) || wholeCrop(crops.before)');
    expect(crops).toContain('fitCrop(crops.after, crops.remainingDefectBox, aspect) || fitCrop(crops.after, null, aspect) || wholeCrop(crops.after)');
  });

  it('gives the same tile shape as a well-formed box would', () => {
    const img = { width: 400, height: 300 };
    const aspect = 3 / 4;
    expect(fitCrop(img, { x1: 0.3, y1: 0.25 }, aspect)).toBeNull();
    const trimmed = fitCrop(img, null, aspect);
    const marked = fitCrop(img, { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.5 }, aspect);
    expect(trimmed.box).toBeNull();
    expect(trimmed.w / trimmed.h).toBeCloseTo(aspect, 5);
    expect(trimmed.w / trimmed.h).toBeCloseTo(marked.w / marked.h, 5);
  });
});
