/**
 * Fixture case discovery (fs only, no pipeline imports). Same layout as scripts/seed-demo.mjs:
 *   fixtures/photos/<case>/{before.*, after.*, meta.json}
 *   fixtures/photos/history/<nn>/{...}
 * Folders starting with "_" or "." are skipped. `reuseAfterFrom` borrows another case's after photo.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const PHOTO_EXTS = ['jpg', 'jpeg', 'png', 'heic', 'webp'];

async function isDir(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Pick `<base>.<ext>` from a file list (case-insensitive, first by name). Pure. */
export function pickPhoto(files, base) {
  return (
    files
      .filter((f) => {
        const m = /^(.*)\.([^.]+)$/.exec(f);
        return m && m[1].toLowerCase() === base && PHOTO_EXTS.includes(m[2].toLowerCase());
      })
      .sort()[0] || null
  );
}

/** Read one case folder. Returns { name, dir, before, after, meta, error }. */
export async function readCaseDir(dir, name = path.basename(dir)) {
  const c = { name, dir, before: null, after: null, meta: null, error: null };
  let files;
  try {
    files = await readdir(dir);
  } catch (e) {
    c.error = `cannot read ${dir}: ${e.message}`;
    return c;
  }
  const b = pickPhoto(files, 'before');
  const a = pickPhoto(files, 'after');
  c.before = b ? path.join(dir, b) : null;
  c.after = a ? path.join(dir, a) : null;
  if (files.includes('meta.json')) {
    try {
      c.meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
    } catch (e) {
      c.error = `meta.json is not valid JSON (${e.message})`;
    }
  }
  return c;
}

/** All case folders under a fixtures root, with reuseAfterFrom resolved. */
export async function loadCases(root) {
  if (!(await isDir(root))) return [];
  const out = [];
  for (const entry of (await readdir(root)).sort()) {
    if (entry.startsWith('.') || entry.startsWith('_')) continue;
    const full = path.join(root, entry);
    if (!(await isDir(full))) continue;
    if (entry === 'history') {
      for (const sub of (await readdir(full)).sort()) {
        if (sub.startsWith('.') || sub.startsWith('_')) continue;
        if (await isDir(path.join(full, sub))) out.push(await readCaseDir(path.join(full, sub), `history/${sub}`));
      }
      continue;
    }
    out.push(await readCaseDir(full, entry));
  }
  return resolveReuse(out);
}

/** Fill `after` from meta.reuseAfterFrom and mark which cases are runnable. Pure. */
export function resolveReuse(cases) {
  const byName = new Map(cases.map((c) => [c.name, c]));
  return cases.map((c) => {
    const r = { ...c, reusedFrom: null };
    const src = c.meta?.reuseAfterFrom ? String(c.meta.reuseAfterFrom).replace(/\/+$/, '') : null;
    if (!r.after && src) {
      const s = byName.get(src);
      if (s?.after) {
        r.after = s.after;
        r.reusedFrom = src;
      } else if (!r.error) r.error = `reuseAfterFrom "${src}" has no after photo`;
    }
    if (!r.error) {
      const missing = [!r.before && 'before photo', !r.after && 'after photo', !r.meta && 'meta.json'].filter(Boolean);
      if (missing.length) r.error = `missing ${missing.join(', ')}`;
      else if (!r.meta.summary) r.error = 'meta.summary is required';
    }
    r.runnable = !r.error;
    return r;
  });
}
