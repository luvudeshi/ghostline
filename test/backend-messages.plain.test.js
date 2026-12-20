import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { safe, UNFINISHED } from '../src/resolvers/panel.js';

/**
 * The sentences a person reads when the backend refuses or fails (docs/design/DESIGN_SYSTEM.md,
 * Microcopy): plain sentence case, never an apology, and none of Ghostline's internal words.
 *
 * This reads the first argument of every `new UserError(...)`, `new AdminError(...)` and
 * `new ConfluenceError(...)` in the code that answers a page: those classes exist to carry a
 * message to a person. `${...}` parts are left out, so a work item key or Jira's own reason
 * never trips a rule. Rovo's ActionError is read by an agent, which needs parameter names, so
 * only the tone rule applies to it.
 */
const DIRS = ['src/resolvers', 'src/validator', 'src/confluence', 'src/rovo', 'src/graph'];
const FILES = DIRS.flatMap((d) => readdirSync(new URL(`../${d}/`, import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`));

/** The source of the call's first argument, from just after `(` to its matching `)`. */
function argumentAt(src, open) {
  let depth = 1;
  let quote = null;
  const braces = []; // template `${` nesting: the depth of `{` inside each open expression
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (quote === '`' && c === '$' && src[i + 1] === '{') {
        braces.push(0);
        quote = null;
        i++;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{' && braces.length) braces[braces.length - 1]++;
    else if (c === '}' && braces.length) {
      if (braces[braces.length - 1] === 0) {
        braces.pop();
        quote = '`';
      } else braces[braces.length - 1]--;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return src.slice(open, i);
  }
  return src.slice(open);
}

/** The words of the string literals in a piece of source, with every `${...}` replaced by "X". */
function proseOf(arg) {
  let out = '';
  let quote = null;
  let skip = 0; // > 0 while inside a template expression
  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    if (skip) {
      if (c === '{') skip++;
      else if (c === '}' && --skip === 0) out += 'X';
      continue;
    }
    if (!quote) {
      if (c === "'" || c === '"' || c === '`') quote = c;
      continue;
    }
    if (c === '\\') {
      out += arg[++i] === 'n' ? ' ' : arg[i];
    } else if (quote === '`' && c === '$' && arg[i + 1] === '{') {
      skip = 1;
      i++;
    } else if (c === quote) quote = null;
    else out += c;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function messages(classes) {
  const found = [];
  const re = new RegExp(`new (${classes.join('|')})\\(`, 'g');
  for (const file of FILES) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(re)) {
      const text = proseOf(argumentAt(src, m.index + m[0].length));
      // A message built somewhere else (`new UserError(reason)`) has no words to read here.
      if (text) found.push({ where: `${file}:${src.slice(0, m.index).split('\n').length}`, text });
    }
  }
  return found;
}

const FOR_PEOPLE = messages(['UserError', 'AdminError', 'ConfluenceError']);
const FOR_AGENTS = messages(['ActionError']);
const breaking = (list, rule) => list.filter((m) => rule(m.text)).map((m) => `${m.where}  ${m.text}`);

describe('backend messages are written for the person reading them', () => {
  it('finds the messages it is meant to read', () => {
    expect(FOR_PEOPLE.length).toBeGreaterThan(90);
    expect(FOR_AGENTS.length).toBeGreaterThan(8);
    expect(proseOf(argumentAt("x(`Work item ${a ? 'b' : `c${d}`} wasn't found.`, 404) + y()", 2))).toBe("Work item X wasn't found.");
  });

  it('never apologises, begs or shrugs', () => {
    const tone = /\b(please|sorry|apologi[sz]e|oops|unfortunately|whoops)\b|something went wrong|unknown error|internal error|unexpected error/i;
    expect(breaking([...FOR_PEOPLE, ...FOR_AGENTS], (t) => tone.test(t))).toEqual([]);
  });

  it('uses no internal word where a person reads it', () => {
    // Words that only mean something inside the code. "issue" is "work item" in Jira's own pages.
    const internal =
      /\b(KVS|seal|sealed|resolver|payload|property|properties|queue|queued|enqueue|forensic|forensics|ticket|tickets|issue|issues|JQL|base64|multipart|mime ?type|issueKey|projectKey|attachmentId|afterAttachmentId|uploadId|earlierKey|caseId|spaceKey)\b/i;
    expect(breaking(FOR_PEOPLE, (t) => internal.test(t))).toEqual([]);
  });

  it('starts like a sentence and ends like one', () => {
    // "X" stands for a `${...}` part: a key at the start, or a shared hint at the end.
    expect(breaking(FOR_PEOPLE, (t) => !/^[A-Z"]/.test(t))).toEqual([]);
    expect(breaking(FOR_PEOPLE, (t) => !/[.X]$/.test(t))).toEqual([]);
  });

  it('a failure with no message of its own never names a handler', async () => {
    const quiet = () => {};
    const original = console.error;
    console.error = quiet;
    try {
      expect(await safe('getImage', async () => Promise.reject(new Error('')))({})).toEqual({ error: UNFINISHED });
    } finally {
      console.error = original;
    }
    expect(UNFINISHED).toBe("Ghostline couldn't finish that. Try again in a moment.");
    for (const file of ['src/resolvers/panel.js', 'src/resolvers/admin.js', 'src/rovo/actions.js']) {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).not.toMatch(/\$\{(name|key)\} failed`/);
    }
    expect(readFileSync(new URL('../src/resolvers/admin.js', import.meta.url), 'utf8')).toContain(JSON.stringify(UNFINISHED));
  });
});
