// Admin settings save (static/admin/src/App.jsx): one save at a time. The host flag's "Save changes" stays
// clickable while a save runs, and a second save would send the same updatedAt, so the server would answer
// with a false "Another admin saved Ghostline settings" conflict. App.jsx is JSX, so it is checked as source.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noComments = (s) => s.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');
const app = noComments(readFileSync(path.join(ROOT, 'static/admin/src/App.jsx'), 'utf8'));
const save = app.slice(app.indexOf('const save = async () => {'), app.indexOf('const discard = () => {'));

describe('admin save: one at a time', () => {
  it('keeps an in-flight ref', () => {
    expect(app).toMatch(/const savingRef = useRef\(false\);/);
  });

  it('returns early while a save runs, before calling the server', () => {
    const guard = save.indexOf('if (savingRef.current) return;');
    const set = save.indexOf('savingRef.current = true;');
    const call = save.indexOf('api.saveSettings(');
    expect(guard).toBeGreaterThan(-1);
    expect(set).toBeGreaterThan(guard);
    expect(call).toBeGreaterThan(set);
  });

  it('clears the ref in finally, so a failed save can be retried', () => {
    expect(save).toMatch(/finally \{\s*savingRef\.current = false;\s*setSaving\(false\);/);
  });

  it('the host flag saves through the same guarded function', () => {
    expect(app).toMatch(/\{ text: 'Save changes', onClick: \(\) => saveRef\.current\(\) \}/);
    expect(app).toMatch(/saveRef\.current = save;/);
  });
});
