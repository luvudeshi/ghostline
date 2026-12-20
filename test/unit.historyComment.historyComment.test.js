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

  it('treats null keys as an empty list', () => {
    expect(paras(historyComment({ keys: null }))).toHaveLength(3);
  });
});
