// Offline on a phone, Verify fix waits for the connection with no time limit (busy stays true). Close must
// stay usable while it waits: leaving unmounts the flow, which ends the wait before anything is sent.
// CaptureFlow.jsx is JSX, so it is checked as source here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flow = readFileSync(path.join(ROOT, 'static/panel/src/components/capture/CaptureFlow.jsx'), 'utf8');

describe('Capture: Close while the upload waits for a connection', () => {
  it('Close is disabled while busy, except while waiting offline', () => {
    const close = flow.match(/<Button\s[^>]*onClick=\{onCancel\}[^>]*>\s*Close\s*<\/Button>/);
    expect(close).not.toBeNull();
    expect(close[0]).toContain("disabled={busy && uploadStatus?.phase !== 'offline'}");
  });

  it('the offline wait ends on unmount and the upload stops before sending', () => {
    expect(flow).toMatch(/setInterval\(\(\) => \(!isOffline\(\) \|\| !signal\.alive\) && done\(\), \d+\)/);
    expect(flow).toMatch(/setUploadStatus\(\{ phase: 'offline'[^}]*\}\);\s*await waitForOnline\(signal\);\s*if \(!signal\.alive\) return;/);
    expect(flow).toMatch(/return \(\) => \{\s*signal\.alive = false;/);
  });
});
