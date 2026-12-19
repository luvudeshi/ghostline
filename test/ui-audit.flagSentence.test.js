import { describe, it, expect } from 'vitest';
import { runForensics } from '../src/pipeline/forensics.js';
import { flagSentence, flagWords } from '../static/audit/src/components/copy.js';

const H = 'ffffffffffffffff';
const sentences = (text) => text.split(/(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);

describe('flagSentence: one sentence per photo check (audit evidence, review queue, check tags)', () => {
  it('shows the server detail alone when there is one, so no sentence is printed twice', () => {
    const flags = [
      ...runForensics({ before: { dhash: H, capturedAt: '2026-01-02T10:00:00Z' }, after: { dhash: H, attachmentId: 'a1' }, issueCreated: '2026-01-01T00:00:00Z' }),
      ...runForensics({
        before: { dhash: '0000000000000000' },
        after: { dhash: H, attachmentId: 'a2', capturedAt: '2026-01-01T10:00:00Z', gps: { lat: 51.5, lon: -0.12 } },
        otherPhotos: [{ dhash: H, issueKey: 'GHST-1', attachmentId: 'x' }],
        issueCreated: '2026-02-01T00:00:00Z',
      }),
    ];
    const codes = flags.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['after_identical_to_before', 'no_exif', 'after_reused_from_other_issue', 'after_captured_before_ticket']));
    for (const f of flags) {
      const text = flagSentence(f);
      expect(text).toBeTruthy();
      const list = sentences(text);
      expect(new Set(list).size, text).toBe(list.length);
      // The generic sentence is never appended to a detail that already says it.
      const generic = flagWords(f).sentence;
      if (generic) expect(text.split(generic).length - 1, text).toBeLessThanOrEqual(1);
    }
    expect(flagSentence(flags.find((f) => f.code === 'after_reused_from_other_issue'))).toBe('The after photo is already attached to GHST-1.');
  });

  it('falls back to the generic sentence when the detail is missing or only internals', () => {
    expect(flagSentence({ code: 'after_identical_to_before', hard: true })).toBe(flagWords({ code: 'after_identical_to_before' }).sentence);
    expect(flagSentence({ code: 'after_identical_to_before', hard: true, detail: 'Perceptual hash distance 0 (byte-identical image).' })).toBe(
      'The after photo is the same picture as the before photo.',
    );
  });

  it('keeps wall tags short (1 to 4 words, fits a 150px tile)', () => {
    expect(flagWords({ code: 'after_identical_to_before' }).label).toBe('Same photo');
  });
});
