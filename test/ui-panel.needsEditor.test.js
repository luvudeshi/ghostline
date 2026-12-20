// Someone with Create attachments but not Edit work items may attach the after photo, but not start the
// check: uploadAfterPhoto answers { queued: false, needsEditor: true, queueError }. The panel must then
// show the server's sentence as it is, not retry requestVerify (which would be refused) and not offer
// "Verify attached photo". CaptureFlow.jsx and App.jsx are JSX, so they are checked as source here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flow = readFileSync(path.join(ROOT, 'static/panel/src/components/capture/CaptureFlow.jsx'), 'utf8');
const app = readFileSync(path.join(ROOT, 'static/panel/src/App.jsx'), 'utf8');

describe('Panel: photo attached by someone who may not start the check', () => {
  it('CaptureFlow skips the requestVerify retry when needsEditor is set and keeps the server sentence', () => {
    const branch = flow.match(/if \(res\.queued === false\) \{([\s\S]*?)\n      onUploaded\(/);
    expect(branch).not.toBeNull();
    const body = branch[1];
    const needs = body.indexOf('if (res.needsEditor) {');
    const retry = body.indexOf('await api.requestVerify(res.attachmentId)');
    expect(needs).toBeGreaterThanOrEqual(0);
    expect(retry).toBeGreaterThan(needs);
    // The needsEditor branch only copies the server's sentence; the retry lives in the else branch.
    expect(body.slice(needs, retry)).toMatch(/if \(res\.needsEditor\) \{\s*(\/\/[^\n]*\n\s*)*queueError = res\.queueError;\s*\} else \{/);
  });

  it('CaptureFlow passes needsEditor on to onUploaded', () => {
    expect(flow).toMatch(/onUploaded\(\{[\s\S]*?needsEditor: Boolean\(res\?\.needsEditor\),[\s\S]*?\}\);/);
  });

  it('App shows the server sentence alone, and offers Verify attached photo only to someone who may run it', () => {
    expect(app).toMatch(/const onUploaded = \(\{[^}]*needsEditor = false[^}]*\}\) =>/);
    expect(app).toContain('text: needsEditor ? queueError : `${queueError} Select Verify attached photo to try again.`');
  });
});
