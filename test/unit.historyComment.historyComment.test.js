// Edge cases for historyComment not covered in test/backend-core.recurrenceSweep.test.js: unknown
// kind, empty keys, non-https and trailing-slash site URLs, key encoding, and the recycled footnote.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/graph/publish.js', () => ({ resolveBaseUrl: vi.fn(async () => null) }));

const { historyComment, HISTORY_SUBTLE } = await import('../src/pipeline/historyComment.js');

const paras = (doc) => doc.content[0].content;
const texts = (doc) => paras(doc).map((p) => p.content[0].text ?? p.content[0].attrs?.url);

describe('historyComment edge cases', () => {
  it('builds a came-back note with the one-item sentence by default', () => {
    const doc = historyComment();
    expect(doc.type).toBe('doc');
    expect(doc.version).toBe(1);
    expect(doc.content[0].attrs).toEqual({ panelType: 'note' });
    expect(texts(doc)).toEqual([
      'This problem came back.',
      'The before photo matches the after photo of a work item that was closed as fixed.',
      'Linked as Relates, so the history stays together.',
    ]);
  });

  it('falls back to came-back copy for an unknown kind', () => {
    expect(texts(historyComment({ kind: 'other', keys: ['FAC-1'] }))[0]).toBe('This problem came back.');
  });

  it('never adds the Relates footnote to a recycled warning', () => {
    const doc = historyComment({ kind: 'recycled', keys: ['FAC-1', 'FAC-2'], linked: true });
    expect(JSON.stringify(doc)).not.toContain('Linked as Relates');
    expect(paras(doc)).toHaveLength(4);
    expect(texts(doc)[1]).toMatch(/^It is the same picture as the after photos of work items/);
  });

  it('colours the footnote with the subtle text colour', () => {
    const last = paras(historyComment({ keys: ['FAC-1'] })).at(-1).content[0];
    expect(HISTORY_SUBTLE).toBe('#626f86');
    expect(last.marks).toEqual([{ type: 'textColor', attrs: { color: '#626f86' } }]);
  });

  it('writes plain keys for a non-https site URL', () => {
    const doc = historyComment({ keys: ['FAC-1'], base: 'http://acme.atlassian.net' });
    expect(JSON.stringify(doc)).not.toContain('inlineCard');
  });

  it('strips trailing slashes from the site URL and encodes the key', () => {
    const doc = historyComment({ keys: ['FAC 1/x'], base: 'https://acme.atlassian.net///' });
    expect(paras(doc)[2].content[0]).toEqual({ type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/FAC%201%2Fx' } });
  });

  it('drops empty, missing and non-string keys', () => {
    const doc = historyComment({ keys: ['', null, { issueKey: '' }, {}, 12, 'FAC-2'], base: null });
    expect(texts(doc).slice(2, -1)).toEqual(['FAC-2']);
  });

  describe('#448 earlier work items that are not named', () => {
    const base = 'https://acme.atlassian.net';
    const RELATES = 'Linked as Relates, so the history stays together.';

    it('the only earlier work item is restricted: no link, no key, one line that says why', () => {
      const doc = historyComment({ keys: ['FAC-2'], base, unnamed: ['FAC-2'] });
      expect(texts(doc)).toEqual([
        'This problem came back.',
        'The before photo matches the after photo of a work item that was closed as fixed.',
        'That work item is restricted, so it is not named here.',
        RELATES,
      ]);
      expect(JSON.stringify(doc)).not.toContain('FAC-2');
      expect(JSON.stringify(doc)).not.toContain('inlineCard');
    });

    it('some are restricted: the others keep their links, and the count is said after them', () => {
      const one = historyComment({ keys: ['FAC-1', 'FAC-2', 'FAC-3'], base, unnamed: new Set(['fac-2']) });
      expect(texts(one)).toEqual([
        'This problem came back.',
        expect.stringMatching(/^The before photo matches the after photos? of work items/),
        `${base}/browse/FAC-1`,
        `${base}/browse/FAC-3`,
        'One of them is restricted, so it is not named here.',
        RELATES,
      ]);
      const two = historyComment({ keys: ['FAC-1', 'FAC-2', 'FAC-3'], base, unnamed: ['FAC-2', 'FAC-3'] });
      expect(texts(two).slice(2)).toEqual([`${base}/browse/FAC-1`, '2 of them are restricted, so they are not named here.', RELATES]);
      expect(JSON.stringify(two)).not.toMatch(/FAC-[23]/);
    });

    it('all of several are restricted', () => {
      const doc = historyComment({ keys: ['FAC-2', 'FAC-3'], base: null, unnamed: ['FAC-2', 'FAC-3'] });
      expect(texts(doc).slice(2)).toEqual(['Those work items are restricted, so they are not named here.', RELATES]);
      expect(JSON.stringify(doc)).not.toMatch(/FAC-[23]/);
    });

    it('#457 unchecked: the line says "may be restricted", in every form', () => {
      const line = (keys, unnamed) => texts(historyComment({ keys, base: null, unnamed, unchecked: true })).at(-2);
      expect(line(['FAC-2'], ['FAC-2'])).toBe('That work item may be restricted, so it is not named here.');
      expect(line(['FAC-2', 'FAC-3'], ['FAC-2', 'FAC-3'])).toBe('Those work items may be restricted, so they are not named here.');
      expect(line(['FAC-1', 'FAC-2'], ['FAC-2'])).toBe('One of them may be restricted, so it is not named here.');
      expect(line(['FAC-1', 'FAC-2', 'FAC-3'], ['FAC-2', 'FAC-3'])).toBe('2 of them may be restricted, so they are not named here.');
      // Nothing unnamed: `unchecked` alone adds no line.
      expect(texts(historyComment({ keys: ['FAC-1'], base: null, unchecked: true }))).toEqual(texts(historyComment({ keys: ['FAC-1'], base: null })));
      expect(texts(historyComment({ kind: 'recycled', keys: ['FAC-2'], base: null, unnamed: ['FAC-2'], unchecked: true })).at(-1)).toBe(
        'That work item may be restricted, so it is not named here.',
      );
    });

    it('the recycled-photo warning leaves them unnamed the same way, and a key that is not in `keys` changes nothing', () => {
      const doc = historyComment({ kind: 'recycled', keys: ['FAC-1', 'FAC-2'], base, unnamed: ['FAC-2', 'FAC-99'] });
      expect(texts(doc)).toEqual([
        'This before photo was used before.',
        expect.stringMatching(/^It is the same picture as the after photos of work items/),
        `${base}/browse/FAC-1`,
        'One of them is restricted, so it is not named here.',
      ]);
      expect(texts(historyComment({ keys: ['FAC-1'], base, unnamed: ['FAC-99'] }))).toEqual(texts(historyComment({ keys: ['FAC-1'], base })));
    });
  });

  it('treats null keys as an empty list', () => {
    expect(paras(historyComment({ keys: null }))).toHaveLength(3);
  });
});
