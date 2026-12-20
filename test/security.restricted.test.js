// #448, write side: which matched work items may be named on another work item (src/security/restricted.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ requestJira: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (strings, ...vals) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < vals.length ? (vals[i] instanceof URLSearchParams ? vals[i].toString() : encodeURIComponent(vals[i])) : ''), ''),
  });
  const api = { asUser: () => ({ requestJira: m.requestJira }), asApp: () => ({ requestJira: m.requestJira }) };
  return { default: api, route };
});

const { UNNAMED_WORK_ITEM, restrictedKeys, matchLevels, unnameKeys, unnameRestrictedMatches, markRestricted, settleUnchecked, nameable, unnamedPhrase } = await import('../src/security/restricted.js');
const { FLAGS } = await import('../src/contracts.js');
const { AFTER_SIMILAR_TO_OTHER_ISSUE } = await import('../src/pipeline/forensics.js');

const res = (body, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });

/**
 * The site as the app reads it. `levels`: key -> security level id, null (no level), 'missing' (404),
 * 'broken' (the request fails every time), 'down' (Jira answers 503 every time) or 'flaky' (fails once,
 * then answers: no level). A key that is not listed has no level.
 */
function site(levels = {}) {
  const failedOnce = new Set();
  m.requestJira.mockImplementation(async (r) => {
    const hit = r.value.match(/^\/rest\/api\/3\/issue\/([^?]+)\?fields=security$/);
    if (!hit) return res({}, 404);
    const key = decodeURIComponent(hit[1]);
    let level = levels[key];
    if (level === 'missing') return res({}, 404);
    if (level === 'broken') throw new Error('socket hang up');
    if (level === 'down') return res({ errorMessages: ['Service unavailable'] }, 503);
    if (level === 'flaky') {
      if (!failedOnce.has(key)) {
        failedOnce.add(key);
        throw new Error('socket hang up');
      }
      level = null;
    }
    return res({ key: hit[1], fields: { security: level ? { id: level, name: `Level ${level}` } : null } });
  });
}
const asked = () => m.requestJira.mock.calls.map(([r]) => r.value.match(/issue\/([^?]+)/)[1]);

beforeEach(() => vi.clearAllMocks());

describe('restrictedKeys', () => {
  it('a work item with no security level is never restricted', async () => {
    site({});
    expect([...(await restrictedKeys('FAC-9', ['FAC-1', 'FAC-2']))]).toEqual([]);
  });

  it('a level this work item does not share is restricted; the same level is not', async () => {
    site({ 'FAC-9': '10000', 'FAC-1': '10000', 'FAC-2': '10001', 'FAC-3': null });
    expect([...(await restrictedKeys('FAC-9', ['FAC-1', 'FAC-2', 'FAC-3']))]).toEqual(['FAC-2']);
    // This work item has no level: any level on the other one is unshared.
    site({ 'FAC-1': '10000' });
    expect([...(await restrictedKeys('FAC-9', ['FAC-1', 'FAC-3']))]).toEqual(['FAC-1']);
  });

  it('a work item the app cannot read, or a lookup that fails, counts as restricted', async () => {
    site({ 'FAC-1': 'missing', 'FAC-2': 'broken' });
    expect([...(await restrictedKeys('FAC-9', ['FAC-1', 'FAC-2', 'FAC-3']))].sort()).toEqual(['FAC-1', 'FAC-2']);
  });

  it('#457 matchLevels keeps a failed lookup apart from a confirmed restriction', async () => {
    // FAC-1: a level this work item is not on. FAC-2: the app can't read it. FAC-3, FAC-4: the lookup fails.
    site({ 'FAC-1': '10000', 'FAC-2': 'missing', 'FAC-3': 'broken', 'FAC-4': 'down', 'FAC-5': null });
    const { restricted, unsure } = await matchLevels('FAC-9', ['FAC-1', 'FAC-2', 'FAC-3', 'FAC-4', 'FAC-5']);
    expect([...restricted].sort()).toEqual(['FAC-1', 'FAC-2']);
    expect([...unsure].sort()).toEqual(['FAC-3', 'FAC-4']);
  });

  it('#457 a lookup that fails once is tried once more, and then answers', async () => {
    site({ 'FAC-1': 'flaky' });
    expect(await matchLevels('FAC-9', ['FAC-1'])).toEqual({ restricted: new Set(), unsure: new Set() });
    expect(asked().filter((k) => k === 'FAC-1')).toHaveLength(2);
  });

  it('#457 this work item\'s own lookup failing: a match with a level is unsure, not restricted for good; one without is named', async () => {
    // FAC-1 has a level, and so may this work item: whether they share it is not known.
    site({ 'FAC-9': 'broken', 'FAC-1': '10000', 'FAC-2': null, 'FAC-3': 'missing' });
    expect(await matchLevels('FAC-9', ['FAC-1', 'FAC-2', 'FAC-3'])).toEqual({ restricted: new Set(['FAC-3']), unsure: new Set(['FAC-1']) });
    // Not written while unknown, either.
    expect([...(await restrictedKeys('FAC-9', ['FAC-1', 'FAC-2']))]).toEqual(['FAC-1']);
  });

  it('this work item itself is never in the answer, keys are read once each, and nothing is asked for an empty list', async () => {
    site({ 'FAC-1': '10000' });
    expect([...(await restrictedKeys('fac-9', ['FAC-9', 'fac-1', 'FAC-1', '', null]))]).toEqual(['FAC-1']);
    expect(asked().sort()).toEqual(['FAC-1', 'FAC-9']);
    vi.clearAllMocks();
    expect([...(await restrictedKeys('FAC-9', ['FAC-9']))]).toEqual([]);
    expect([...(await restrictedKeys('FAC-9', []))]).toEqual([]);
    expect(m.requestJira).not.toHaveBeenCalled();
  });
});

describe('unnameKeys', () => {
  it('replaces the keys in text, keeps `sources` and the technician\'s own words, and leaves the input alone', () => {
    const verdict = {
      reasons: ['The after photo is already attached to FAC-2.', 'Same valve and asset tag CHW-PR-112.'],
      flags: [{ code: 'x', detail: 'Attached to FAC-2. It also looks like photos on FAC-3, FAC-4.', sources: ['FAC-2'] }],
      resolutionComment: 'Same joint as FAC-2.',
      after: { attachmentId: '10', filename: 'FAC-2 after.jpg' },
      confidence: 80,
    };
    const out = unnameKeys(verdict, new Set(['FAC-2']));
    expect(out).toEqual({
      reasons: [`The after photo is already attached to ${UNNAMED_WORK_ITEM}.`, 'Same valve and asset tag CHW-PR-112.'],
      flags: [{ code: 'x', detail: `Attached to ${UNNAMED_WORK_ITEM}. It also looks like photos on FAC-3, FAC-4.`, sources: ['FAC-2'] }],
      resolutionComment: 'Same joint as FAC-2.',
      after: { attachmentId: '10', filename: 'FAC-2 after.jpg' }, // the photo's own record: the file name is the uploader's
      confidence: 80,
    });
    expect(verdict.reasons[0]).toContain('FAC-2');
  });

  it('says a run of unnamed work items once, and never touches a longer key or tag that starts the same', () => {
    const text = 'It also looks like photos on FAC-2, FAC-3, FAC-21 and tag FAC-2-A.';
    expect(unnameKeys(text, ['FAC-2', 'FAC-3'])).toBe('It also looks like photos on other work items, FAC-21 and tag FAC-2-A.');
    expect(unnameKeys('On FAC-2 and FAC-3.', ['FAC-2', 'FAC-3'])).toBe('On other work items.');
    expect(unnameKeys('On FAC-1, FAC-2.', ['FAC-2'])).toBe(`On FAC-1, ${UNNAMED_WORK_ITEM}.`);
  });

  it('#457 never says "another work item" twice in one string for two different work items', () => {
    const detail = 'The after photo is already attached to FAC-2. It also looks like photos on FAC-3.';
    expect(unnameKeys(detail, ['FAC-2', 'FAC-3'])).toBe('The after photo is already attached to another work item. It also looks like photos on one more work item.');
    expect(unnameKeys(`${detail.slice(0, -1)}, FAC-4.`, ['FAC-2', 'FAC-3', 'FAC-4'])).toBe(
      'The after photo is already attached to another work item. It also looks like photos on other work items.',
    );
    // Each string starts afresh, and the words the similar-photo sentence already has are not counted.
    const similar = 'The after photo closely resembles a photo on FAC-2. It may be the same thing photographed again for another work item, or a recycled photo.';
    expect(unnameKeys({ reasons: [detail, similar] }, ['FAC-2', 'FAC-3']).reasons).toEqual([
      'The after photo is already attached to another work item. It also looks like photos on one more work item.',
      'The after photo closely resembles a photo on another work item. It may be the same thing photographed again for another work item, or a recycled photo.',
    ]);
  });

  it('returns the value itself when there is nothing to take out', () => {
    const v = { reasons: ['x'] };
    expect(unnameKeys(v, new Set())).toBe(v);
    expect(unnameKeys(v, null)).toBe(v);
  });
});

describe('unnameRestrictedMatches', () => {
  const reused = (detail, sources) => ({ code: FLAGS.AFTER_REUSED_FROM_OTHER_ISSUE.code, hard: true, detail, sources });
  const similar = (detail) => ({ code: AFTER_SIMILAR_TO_OTHER_ISSUE.code, hard: false, detail });

  it('a reused photo from a restricted work item: the text says "another work item", `sources` keeps the key', async () => {
    site({ 'FAC-2': '10000' });
    const verdict = {
      verdict: 'fail',
      reasons: ['The after photo is already attached to FAC-2.'],
      flags: [reused('The after photo is already attached to FAC-2. It also looks like photos on FAC-3.', ['FAC-2'])],
      resolutionComment: 'Replaced the gasket.',
    };
    const out = await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2', 'FAC-3']);
    expect(out.reasons).toEqual([`The after photo is already attached to ${UNNAMED_WORK_ITEM}.`]);
    expect(out.flags[0]).toEqual(reused(`The after photo is already attached to ${UNNAMED_WORK_ITEM}. It also looks like photos on FAC-3.`, ['FAC-2']));
    expect(out.verdict).toBe('fail');
  });

  it('a merely similar restricted photo named after the first sentence is unnamed too, and stays out of `sources`', async () => {
    site({ 'FAC-3': '10000' });
    const verdict = { reasons: [], flags: [reused('The after photo is already attached to FAC-2. It also looks like photos on FAC-3.', ['FAC-2'])] };
    const out = await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2', 'FAC-3']);
    expect(out.flags[0].detail).toBe(`The after photo is already attached to FAC-2. It also looks like photos on ${UNNAMED_WORK_ITEM}.`);
    expect(out.flags[0].sources).toEqual(['FAC-2']); // "same photo" groups go by this list: a similar photo never joins it
  });

  it('a similar-photo flag gets a `sources` list holding the keys taken out of its text', async () => {
    site({ 'FAC-2': '10000' });
    const detail = 'The after photo closely resembles a photo on FAC-2. It also looks like photos on FAC-3. It may be the same thing photographed again for another work item, or a recycled photo.';
    const verdict = { reasons: ['Looks like FAC-2.'], flags: [similar(detail)] };
    const out = await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2', 'FAC-3']);
    expect(out.flags[0]).toEqual({ ...similar(detail.replace('FAC-2', UNNAMED_WORK_ITEM)), sources: ['FAC-2'] });
    expect(out.reasons).toEqual([`Looks like ${UNNAMED_WORK_ITEM}.`]);
  });

  it('only keys Ghostline compared against count: an equipment tag in the text is never looked up or changed', async () => {
    site({ 'AHU-2': 'missing', 'FAC-2': null });
    const verdict = { reasons: ['Leak above AHU-2.'], flags: [similar('The after photo closely resembles a photo on FAC-2, near AHU-2.')] };
    const out = await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2']);
    expect(out).toBe(verdict);
    expect(asked()).not.toContain('AHU-2');
  });

  it('returns the verdict itself, with no lookup, when no flag names another work item', async () => {
    site({});
    const verdict = { reasons: ['Fixed.'], flags: [{ code: 'no_exif', hard: false, detail: 'No capture time. See FAC-2.' }] };
    expect(await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2'])).toBe(verdict);
    expect(await unnameRestrictedMatches('FAC-9', { reasons: [] }, ['FAC-2'])).toEqual({ reasons: [] });
    expect(await unnameRestrictedMatches('FAC-9', null, [])).toBeNull();
    expect(m.requestJira).not.toHaveBeenCalled();
  });

  it('returns the verdict itself when the matched work items are not restricted', async () => {
    site({});
    const verdict = { reasons: ['The after photo is already attached to FAC-2.'], flags: [reused('The after photo is already attached to FAC-2.', ['FAC-2'])] };
    expect(await unnameRestrictedMatches('FAC-9', verdict, ['FAC-2'])).toBe(verdict);
  });
});

describe('markRestricted, settleUnchecked, nameable, unnamedPhrase', () => {
  it('marks the entries behind an unshared level and returns the list itself when none is', async () => {
    site({ 'FAC-2': '10000' });
    const list = [{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5 }];
    expect(await markRestricted('FAC-9', list)).toEqual([{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5, restricted: true }]);
    expect(list[1]).toEqual({ issueKey: 'FAC-2', distance: 5 });
    site({});
    expect(await markRestricted('FAC-9', list)).toBe(list);
    vi.clearAllMocks();
    expect(await markRestricted('FAC-9', [])).toEqual([]);
    expect(await markRestricted('FAC-9', null)).toEqual([]);
    expect(m.requestJira).not.toHaveBeenCalled();
  });

  it('#457 a failed lookup is stored as unchecked, never as restricted, and every writer leaves it unnamed', async () => {
    // A site with no security levels at all, and Jira failing for FAC-2 while the match is stored.
    site({ 'FAC-2': 'down' });
    const list = [{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5 }];
    const marked = await markRestricted('FAC-9', list);
    expect(marked).toEqual([{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5, unchecked: true }]);
    expect(JSON.stringify(marked)).not.toContain('restricted');
    // What is written from the stored list leaves it unnamed, and says it is only possibly restricted.
    expect(nameable(marked)).toEqual({ keys: ['FAC-1'], unnamed: ['FAC-2'], unchecked: true });
    // A work item the app can't read at all is a definite answer.
    site({ 'FAC-2': 'missing' });
    expect((await markRestricted('FAC-9', list))[1]).toEqual({ issueKey: 'FAC-2', distance: 5, restricted: true });
  });

  it('#457 a failed lookup never drops a restriction the record already has', async () => {
    // Stored earlier, when the lookups answered: FAC-2 is restricted, FAC-3 is not.
    const stored = [{ issueKey: 'FAC-2', distance: 5, restricted: true }, { issueKey: 'FAC-3', distance: 6 }];
    // Detected again while Jira is failing for both.
    site({ 'FAC-2': 'down', 'FAC-3': 'broken' });
    const again = [{ issueKey: 'fac-2', distance: 4 }, { issueKey: 'FAC-3', distance: 6 }];
    expect(await markRestricted('FAC-9', again, stored)).toEqual([{ issueKey: 'fac-2', distance: 4, restricted: true }, { issueKey: 'FAC-3', distance: 6, unchecked: true }]);
    // This work item's own lookup failing does the same for a match that has a level.
    site({ 'FAC-9': 'down', 'FAC-2': '10000' });
    expect(await markRestricted('FAC-9', [{ issueKey: 'FAC-2', distance: 4 }], stored)).toEqual([{ issueKey: 'FAC-2', distance: 4, restricted: true }]);
    expect(await markRestricted('FAC-9', [{ issueKey: 'FAC-2', distance: 4 }], [])).toEqual([{ issueKey: 'FAC-2', distance: 4, unchecked: true }]);
  });

  it('#457 a lookup that answers replaces the mark an entry came with', async () => {
    // A re-detected match arrives with whatever the caller passed; only the levels as they are now count.
    site({ 'FAC-1': null, 'FAC-2': '10000' });
    expect(await markRestricted('FAC-9', [{ issueKey: 'FAC-1', distance: 3, unchecked: true }, { issueKey: 'FAC-2', distance: 5, unchecked: true }])).toEqual([
      { issueKey: 'FAC-1', distance: 3 },
      { issueKey: 'FAC-2', distance: 5, restricted: true },
    ]);
  });

  it('#457 settleUnchecked looks the unchecked entries up again, and only those', async () => {
    const stored = [
      { issueKey: 'FAC-1', distance: 3 },
      { issueKey: 'FAC-2', distance: 5, restricted: true },
      { issueKey: 'FAC-3', distance: 6, unchecked: true },
      { issueKey: 'FAC-4', distance: 7, unchecked: true },
      { issueKey: 'FAC-5', distance: 8, unchecked: true },
    ];
    site({ 'FAC-3': null, 'FAC-4': '10000', 'FAC-5': 'down' });
    expect(await settleUnchecked('FAC-9', stored)).toEqual([
      { issueKey: 'FAC-1', distance: 3 },
      { issueKey: 'FAC-2', distance: 5, restricted: true },
      { issueKey: 'FAC-3', distance: 6 },
      { issueKey: 'FAC-4', distance: 7, restricted: true },
      { issueKey: 'FAC-5', distance: 8, unchecked: true },
    ]);
    expect([...new Set(asked())].sort()).toEqual(['FAC-3', 'FAC-4', 'FAC-5', 'FAC-9']);
    expect(stored[2]).toEqual({ issueKey: 'FAC-3', distance: 6, unchecked: true });
  });

  it('#457 settleUnchecked answers null, with no lookup, when nothing is unchecked, and null when nothing settles', async () => {
    site({});
    expect(await settleUnchecked('FAC-9', [{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5, restricted: true }, 'FAC-3'])).toBeNull();
    expect(await settleUnchecked('FAC-9', null)).toBeNull();
    expect(m.requestJira).not.toHaveBeenCalled();
    site({ 'FAC-3': 'down' });
    expect(await settleUnchecked('FAC-9', [{ issueKey: 'FAC-3', distance: 6, unchecked: true }])).toBeNull();
  });

  it('#457 settleUnchecked builds on the list as stored after the lookups, so a match added meanwhile is kept', async () => {
    site({ 'FAC-3': null });
    const read = [{ issueKey: 'FAC-3', distance: 6, unchecked: true }];
    // Another job (the sweep) added FAC-7 as unchecked while the lookups ran: it was not asked about, so it stays.
    const latest = vi.fn(async () => [{ issueKey: 'FAC-3', distance: 6, unchecked: true }, { issueKey: 'FAC-7', distance: 2, unchecked: true }]);
    expect(await settleUnchecked('FAC-9', read, latest)).toEqual([{ issueKey: 'FAC-3', distance: 6 }, { issueKey: 'FAC-7', distance: 2, unchecked: true }]);
    expect(latest).toHaveBeenCalledTimes(1);
    // The record was cleared meanwhile: nothing to write.
    expect(await settleUnchecked('FAC-9', read, async () => undefined)).toBeNull();
  });

  it('nameable splits a stored list into the keys to name and the ones to count', () => {
    expect(nameable([{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5, restricted: true }, 'FAC-3', { issueKey: 'fac-1' }, null, {}])).toEqual({
      keys: ['FAC-1', 'FAC-3'],
      unnamed: ['FAC-2'],
      unchecked: false,
    });
    // An unchecked entry is counted with the restricted ones, and the caller is told one is only possibly restricted.
    expect(nameable([{ issueKey: 'FAC-1', distance: 3 }, { issueKey: 'FAC-2', distance: 5, restricted: true }, { issueKey: 'FAC-4', distance: 2, unchecked: true }])).toEqual({
      keys: ['FAC-1'],
      unnamed: ['FAC-2', 'FAC-4'],
      unchecked: true,
    });
    expect(nameable(null)).toEqual({ keys: [], unnamed: [], unchecked: false });
  });

  it('unnamedPhrase reads as part of a sentence', () => {
    expect(unnamedPhrase(1)).toBe('another work item');
    expect(unnamedPhrase(3)).toBe('3 other work items');
  });
});
