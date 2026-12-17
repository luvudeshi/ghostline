/**
 * Pure CLI argument parsing for the local tools (no pipeline imports, safe to unit test).
 */

export const VERIFY_USAGE = `Usage: node --import ./tools/shims/register.mjs tools/verify-local.mjs \\
         --before <before.jpg> --after <after.jpg> --summary "<issue summary>" [options]

  --before <file>        BEFORE photo (reporter)                              (required unless --case)
  --after <file>         AFTER photo (technician)                             (required unless --case)
  --summary <text>       issue summary, used as the localisation prompt       (required unless --case)
  --description <text>   issue description
  --comment <text>       technician's resolution comment (claim check)
  --case <dir>           fixture folder with before.*, after.* and meta.json (fills the fields above;
                         explicit flags still win)
  --model <id>           model for every step (default: GHOSTLINE_MODEL_LIVE or the live default)
  --threshold <n>        PASS confidence threshold (default: THRESHOLDS.PASS_MIN_CONFIDENCE)
  --other <files>        photos already attached to OTHER issues (comma-separated or repeated),
                         for the reused-photo check
  --created <iso>        issue creation time for the capture-time checks
                         (default: before photo's EXIF capture time)
  --out <dir>            output folder (default: tools/out/)
  --json                 print the full result JSON instead of the report
  --no-color             plain output
  -h, --help             this text

Needs ANTHROPIC_API_KEY for the vision steps; without it only forensics run (verdict: uncertain).`;

export const EVAL_USAGE = `Usage: node --import ./tools/shims/register.mjs tools/eval.mjs [options]

Runs every fixtures/photos/<case>/ and history/<nn>/ that has before + after (or reuseAfterFrom)
+ meta.json through baseline + verify, and scores the verdict against meta.expected.

  --only <names>         comma-separated case names or prefixes (e.g. "pass-tile,history/0")
  --model <id>           model for every step (default: GHOSTLINE_MODEL_LIVE or the live default)
  --concurrency <n>      cases in flight at once (default 3)
  --threshold <n>        PASS confidence threshold
  --dir <dir>            fixtures folder (default: fixtures/photos)
  --out <dir>            output folder (default: tools/out/)
  --no-cross             skip the reuse check against earlier cases (history first, then live)
  --no-png               skip evidence PNGs
  --no-color             plain output
  -h, --help             this text`;

/**
 * Generic flag parser. Supports `--flag value`, `--flag=value`, `--no-flag` for booleans and
 * repeated flags for `list` options. Throws on unknown flags or missing values.
 * @param {string[]} argv
 * @param {{string?:string[], number?:string[], boolean?:string[], list?:string[], alias?:Record<string,string>}} spec
 */
export function parseFlags(argv = [], spec = {}) {
  const kinds = new Map();
  for (const k of spec.string || []) kinds.set(k, 'string');
  for (const k of spec.number || []) kinds.set(k, 'number');
  for (const k of spec.boolean || []) kinds.set(k, 'boolean');
  for (const k of spec.list || []) kinds.set(k, 'list');
  const alias = spec.alias || {};
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (!raw.startsWith('-') || raw === '-') {
      out._.push(raw);
      continue;
    }
    let name;
    let inline;
    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      name = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);
      inline = eq >= 0 ? raw.slice(eq + 1) : undefined;
    } else {
      name = alias[raw.slice(1)] || raw.slice(1);
    }
    name = alias[name] || name;
    if (!kinds.has(name) && name.startsWith('no-') && kinds.get(name.slice(3)) === 'boolean') {
      out[name.slice(3)] = false;
      continue;
    }
    const kind = kinds.get(name);
    if (!kind) throw new Error(`unknown option --${name}`);
    if (kind === 'boolean') {
      out[name] = inline === undefined ? true : !/^(false|0|no)$/i.test(inline);
      continue;
    }
    let value = inline;
    if (value === undefined) {
      if (i + 1 >= argv.length || (argv[i + 1].startsWith('--') && argv[i + 1].length > 2)) throw new Error(`--${name} needs a value`);
      value = argv[(i += 1)];
    }
    if (kind === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`--${name} must be a number (got "${value}")`);
      out[name] = n;
    } else if (kind === 'list') {
      (out[name] ||= []).push(...String(value).split(',').map((s) => s.trim()).filter(Boolean));
    } else {
      out[name] = value;
    }
  }
  return out;
}

/** Parse + validate verify-local arguments. Returns { help:true } or normalised options; throws on bad input. */
export function parseVerifyArgs(argv = []) {
  const f = parseFlags(argv, {
    string: ['before', 'after', 'summary', 'description', 'comment', 'model', 'out', 'case', 'created'],
    number: ['threshold'],
    list: ['other'],
    boolean: ['json', 'color', 'help'],
    alias: { h: 'help' },
  });
  if (f.help) return { help: true };
  if (f._.length) throw new Error(`unexpected argument "${f._[0]}"`);
  if (!f.case) {
    const missing = ['before', 'after', 'summary'].filter((k) => !f[k] || !String(f[k]).trim());
    if (missing.length) throw new Error(`missing ${missing.map((m) => `--${m}`).join(', ')}`);
  }
  if (f.threshold !== undefined && (f.threshold < 0 || f.threshold > 100)) throw new Error('--threshold must be 0-100');
  if (f.created !== undefined && !Number.isFinite(Date.parse(f.created))) throw new Error(`--created is not a date: "${f.created}"`);
  return {
    help: false,
    before: f.before ?? null,
    after: f.after ?? null,
    summary: f.summary ?? null,
    description: f.description ?? null,
    comment: f.comment ?? null,
    case: f.case ?? null,
    model: f.model ?? null,
    threshold: f.threshold ?? null,
    created: f.created ?? null,
    other: f.other || [],
    out: f.out ?? null,
    json: Boolean(f.json),
    color: f.color !== false,
  };
}

/** Parse + validate eval arguments. */
export function parseEvalArgs(argv = []) {
  const f = parseFlags(argv, {
    string: ['model', 'out', 'dir'],
    number: ['concurrency', 'threshold'],
    list: ['only'],
    boolean: ['cross', 'png', 'color', 'help'],
    alias: { h: 'help' },
  });
  if (f.help) return { help: true };
  if (f._.length) throw new Error(`unexpected argument "${f._[0]}"`);
  const concurrency = f.concurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer');
  if (f.threshold !== undefined && (f.threshold < 0 || f.threshold > 100)) throw new Error('--threshold must be 0-100');
  return {
    help: false,
    only: f.only || [],
    model: f.model ?? null,
    concurrency,
    threshold: f.threshold ?? null,
    dir: f.dir ?? null,
    out: f.out ?? null,
    cross: f.cross !== false,
    png: f.png !== false,
    color: f.color !== false,
  };
}

/** True when a case name is selected by --only (exact name or prefix; empty list selects all). */
export function selectedByOnly(name, only = []) {
  if (!only.length) return true;
  return only.some((o) => {
    const p = String(o).replace(/\/+$/, '');
    return name === p || name.startsWith(p);
  });
}

/** Filesystem-safe slug for output names. */
export function slugify(text, max = 40) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return s || 'run';
}

/** Compact local timestamp for file names: 20261217-153012. */
export function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}
