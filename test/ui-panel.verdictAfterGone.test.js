// The verdict screen never offers "Close as verified" on a pass whose verified after photo was removed:
// the Done gate and closeAsVerified (src/resolvers/panel.js) both refuse it. The rule lives in
// static/panel/src/components/VerdictCard.jsx (JSX, so it is checked as source here, like other UI tests).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const card = readFileSync(path.join(ROOT, 'static/panel/src/components/VerdictCard.jsx'), 'utf8');

describe('VerdictCard: verified after photo removed', () => {
  it('works out from the photos getState classified (verified one preferred) whether it is gone', () => {
    expect(card).toMatch(
      /const afterGone =\s*isPass &&\s*!alreadyDone &&\s*state\?\.status !== STATUS\.VERIFYING &&\s*verifiedAfterId != null &&\s*photos != null &&\s*String\(photos\.after\?\.id \?\? ''\) !== String\(verifiedAfterId\)/,
    );
  });

  it('never reads a stalled re-check as a removed photo (getState prefers the photo under check while verifying)', () => {
    expect(card).toMatch(/const afterGone =[^;]*state\?\.status !== STATUS\.VERIFYING/);
  });

  it('hides "Close as verified" and offers a new after photo instead, saying why', () => {
    expect(card).toMatch(/\{isPass && !alreadyDone && !afterGone \? \(\s*<Button[^\n]*onClick=\{onCloseVerified\}/);
    // The only "Close as verified" button is that one.
    expect(card.match(/onClick=\{onCloseVerified\}/g)).toHaveLength(1);
    expect(card).toMatch(/\{!isPass \|\| afterGone \? \(\s*<Button appearance=\{isFail \|\| afterGone \? 'primary' : 'default'\}[^\n]*onClick=\{onRecapture\}/);
    expect(card).toContain('The after photo Ghostline checked was removed from this work item. Capture a new after photo to close it as verified.');
    // The gate note then says Done is blocked, not allowed.
    expect(card).toContain("outcome={isPass && !afterGone ? 'pass'");
  });

  it('closes the result card when a refresh reports the after photo removed (its toggle is hidden then)', () => {
    expect(card).toMatch(/const evidenceOpen = showEvidence && !afterGone && Boolean\(state\?\.verdict\?\.evidenceAttachmentId\)/);
    // afterGone is computed before evidenceOpen reads it.
    expect(card.indexOf('const afterGone =')).toBeLessThan(card.indexOf('const evidenceOpen ='));
  });
});
