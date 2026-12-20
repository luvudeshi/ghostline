import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wallColumns, WALL_MAX_COLS } from '../static/audit/src/lib/wallLayout.js';
import { scenarioTest, SCENARIO_TESTS, SCENARIO_META } from '../static/audit/src/lib/samplePlan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

describe('wallColumns (static/audit/src/lib/wallLayout.js)', () => {
  it('fills rows evenly so no tile sits alone', () => {
    expect(wallColumns(7)).toBe(4);
    expect(wallColumns(10)).toBe(5);
    expect(wallColumns(12)).toBe(6);
    expect(wallColumns(13)).toBe(5);
    expect(wallColumns(16)).toBe(6);
  });
  it('never exceeds the row maximum and copes with empty input', () => {
    for (let n = 1; n <= 40; n += 1) {
      const c = wallColumns(n);
      expect(c).toBeGreaterThanOrEqual(1);
      expect(c).toBeLessThanOrEqual(WALL_MAX_COLS);
      const last = n - c * (Math.ceil(n / c) - 1);
      if (n > WALL_MAX_COLS) expect(c - last).toBeLessThan(Math.ceil(n / c));
    }
    expect(wallColumns(0)).toBe(1);
    expect(wallColumns(undefined)).toBe(1);
  });
});

describe('guide chips name what a sample tests, not its verdict', () => {
  it('has a test phrase for every scenario and none of them is a verdict word', () => {
    for (const key of Object.keys(SCENARIO_META)) {
      const t = scenarioTest(key);
      expect(t).toBeTruthy();
      expect(t.short.toLowerCase()).not.toContain(SCENARIO_META[key].label.toLowerCase());
      expect(`${t.short} ${t.sentence}`).not.toMatch(/still broken|will show|reused photo|wrong place|repaired\b/i);
    }
    expect(scenarioTest('nope')).toBeNull();
    expect(Object.keys(SCENARIO_TESTS).sort()).toEqual(Object.keys(SCENARIO_META).sort());
  });
  it('the guide no longer prints "Will show"', () => {
    const src = read('static/audit/src/components/FirstRunGuide.jsx');
    expect(src).not.toMatch(/Will show/);
    expect(src).toMatch(/Tests: \{t\.short\}/);
  });
});

describe('audit copy and marks', () => {
  it('the gap label names what it counts', () => {
    const tab = read('static/audit/src/components/AuditTab.jsx');
    expect(tab).toMatch(/\$\{unverified\} not verified/);
    expect(tab).toMatch(/points not verified/);
  });
  it('review queue thumbnails use corner brackets, not a cloud over the photo', () => {
    const review = read('static/audit/src/components/ReviewTab.jsx');
    expect(review).not.toMatch(/<Marks kind="cloud"/);
  });
});
