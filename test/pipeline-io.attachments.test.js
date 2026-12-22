import { describe, it, expect, vi, beforeEach } from 'vitest';
import { judgedAfterOf } from '../src/jobs/status.js';

const appRequest = vi.fn();
vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, default: { asApp: () => ({ requestJira: appRequest }), asUser: () => ({ requestJira: vi.fn() }) } };
});

const { isImage, toMeta, listImageAttachments, classifyPhotos, downloadAttachment, uploadAttachment, getAttachmentMediaId, MEDIA_ID_TIMEOUT_MS } = await import(
  '../src/pipeline/attachments.js'
);

const REPORTER = 'acc-reporter';
const TECH = 'acc-tech';
const CREATED = '2026-12-01T10:00:00.000Z';
const at = (mins) => new Date(Date.parse(CREATED) + mins * 60000).toISOString();

let nextId = 100;
const att = (filename, mins, author = TECH, mimeType = 'image/jpeg') => ({
  id: String(nextId++),
  filename,
  mimeType,
  size: 1234,
  created: at(mins),
  author: { accountId: author, displayName: 'Someone' },
});

const ids = (r) => ({ before: r.before?.filename ?? null, after: r.after?.filename ?? null });

beforeEach(() => appRequest.mockReset());

describe('isImage / toMeta / listImageAttachments', () => {
  it('accepts supported image types and rejects evidence cards and non-images', () => {
    expect(isImage({ filename: 'a.jpg', mimeType: 'image/jpeg' })).toBe(true);
    expect(isImage({ filename: 'a.png', mimeType: 'image/png' })).toBe(true);
    // HEIC / HEIF / WebP are accepted: photoSource.js analyses them from Jira's rendered thumbnail.
    expect(isImage({ filename: 'a.webp', mimeType: 'image/webp' })).toBe(true);
    expect(isImage({ filename: 'IMG_1.HEIC', mimeType: 'image/heic' })).toBe(true);
    expect(isImage({ filename: 'IMG_1.HEIC', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isImage({ filename: 'scan.pdf', mimeType: 'application/pdf' })).toBe(false);
    expect(isImage({ filename: 'IMG_2.JPG', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isImage({ filename: 'ghostline-evidence-123.png', mimeType: 'image/png' })).toBe(false);
    expect(isImage({ filename: 'Ghostline-Evidence-1.png', mimeType: 'image/png' })).toBe(false);
    expect(isImage({ filename: 'report.pdf', mimeType: 'application/pdf' })).toBe(false);
    expect(isImage({ filename: 'anim.gif', mimeType: 'image/gif' })).toBe(false);
    expect(isImage(null)).toBe(false);
  });

  it('filename hints match whole words only (rafter / aftercooler are not AFTER photos)', () => {
    const at = (id, filename, created, author = 'rep') => ({ id, filename, mimeType: 'image/jpeg', created, authorAccountId: author });
    const single = classifyPhotos({ attachments: [at('1', 'rafter_leak.jpg', '2026-12-01T10:00:00Z')], reporterAccountId: 'rep' });
    expect(single).toEqual({ before: expect.objectContaining({ id: '1' }), after: null });
    const pair = classifyPhotos({
      attachments: [at('1', 'aftercooler_oil.jpg', '2026-12-01T10:00:00Z'), at('2', 'IMG_2.jpg', '2026-12-03T10:00:00Z', 'tech')],
      reporterAccountId: 'rep',
    });
    expect(pair.before.id).toBe('1');
    expect(pair.after.id).toBe('2');
    const hinted = classifyPhotos({
      attachments: [at('1', 'pump_before.jpg', '2026-12-01T10:00:00Z'), at('2', 'pump-after.jpg', '2026-12-03T10:00:00Z', 'tech')],
    });
    expect([hinted.before.id, hinted.after.id]).toEqual(['1', '2']);
  });

  it('accepts an iPhone HEIC as the before photo (decoded via the Jira thumbnail)', () => {
    const photos = classifyPhotos({
      attachments: [
        { id: '1', filename: 'IMG_1.HEIC', mimeType: 'image/heic', created: '2026-12-01T10:00:00Z', authorAccountId: 'rep' },
        { id: '2', filename: 'IMG_1.jpg', mimeType: 'image/jpeg', created: '2026-12-01T10:01:00Z', authorAccountId: 'rep' },
      ],
      reporterAccountId: 'rep',
    });
    expect(photos.before.id).toBe('1');
  });

  it('maps Jira attachments to AttachmentMeta', () => {
    const raw = { id: 42, filename: 'x.jpg', mimeType: 'image/jpeg', size: 9, created: CREATED, author: { accountId: 'u' }, content: 'url' };
    expect(toMeta(raw)).toEqual({ id: '42', filename: 'x.jpg', mimeType: 'image/jpeg', size: 9, created: CREATED, authorAccountId: 'u' });
  });

  it('lists only image attachments of an issue', () => {
    const issue = { fields: { attachment: [att('a.jpg', 0), att('b.pdf', 1, TECH, 'application/pdf'), att('ghostline-evidence-1.png', 2)] } };
    expect(listImageAttachments(issue).map((a) => a.filename)).toEqual(['a.jpg']);
    expect(listImageAttachments({ fields: {} })).toEqual([]);
    expect(listImageAttachments(null)).toEqual([]);
  });
});

describe('classifyPhotos: a panel capture against a newer photo added in Jira (#503)', () => {
  const at = (id, filename, day) => ({ id, filename, mimeType: 'image/jpeg', created: `2026-12-${day}T10:00:00Z`, author: { accountId: id === '1' ? 'rep' : 'tech' } });
  const before = at('1', 'leak.jpg', '01');
  const capture = at('2', 'ghostline-after-1.jpg', '04');
  const redo = at('3', 'IMG_9.jpg', '05');
  const afterFor = (state, attachments = [before, capture, redo]) => {
    const pair = classifyPhotos({ attachments, reporterAccountId: 'rep', judgedAfter: judgedAfterOf(state) });
    expect(pair.before.id).toBe('1');
    return pair.after.id;
  };
  const state = (status, id = '2', extra = {}) => ({ status, verdict: { verdict: 'fail', after: { attachmentId: id } }, ...extra });

  it('Not fixed: the newest after photo wins', () => {
    expect(afterFor(state('fail'))).toBe('3');
    expect(afterFor(state('fail'), [before, capture])).toBe('2'); // nothing newer
    expect(afterFor(state('verifying', '2', { priorStatus: 'fail' }))).toBe('3');
  });

  it('rejected by a reviewer: the newest after photo wins', () => {
    expect(afterFor(state('override_fail'))).toBe('3');
  });

  it('Verified, or approved: the capture keeps winning', () => {
    expect(afterFor(state('pass'))).toBe('2');
    expect(afterFor(state('override_pass'))).toBe('2');
  });

  it('Needs review, or not checked yet: the capture keeps winning', () => {
    expect(afterFor(state('uncertain'))).toBe('2');
    expect(afterFor(null)).toBe('2');
    expect(afterFor({ status: 'baselined' })).toBe('2');
  });

  it('once the redo is judged, the older capture does not come back; a newer capture does win', () => {
    for (const s of ['pass', 'uncertain', 'fail']) expect(afterFor(state(s, '3'))).toBe('3');
    const second = at('4', 'ghostline-after-2.jpg', '06');
    for (const s of ['pass', 'uncertain', 'fail']) expect(afterFor(state(s, '3'), [before, capture, redo, second])).toBe('4');
  });

  it('a newer photo named "before" is not a redo', () => {
    expect(afterFor(state('fail'), [before, capture, at('5', 'before-2.jpg', '06')].filter((a) => a.id !== '1').concat({ ...before, filename: 'before.jpg' }))).toBe('2');
  });
});

describe('classifyPhotos', () => {
  const base = { reporterAccountId: REPORTER, issueCreated: CREATED };

  it('returns nulls without images', () => {
    expect(classifyPhotos({ ...base, attachments: [] })).toEqual({ before: null, after: null });
    expect(classifyPhotos({ ...base, attachments: [att('ghostline-evidence-1.png', 5, TECH, 'image/png')] })).toEqual({
      before: null,
      after: null,
    });
  });

  it('typical flow: reporter photo is before, later tech photo is after', () => {
    const attachments = [att('IMG_001.jpg', 1, REPORTER), att('IMG_777.jpg', 60 * 24, TECH)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'IMG_001.jpg', after: 'IMG_777.jpg' });
  });

  it('a single photo is only a before', () => {
    expect(ids(classifyPhotos({ ...base, attachments: [att('IMG_001.jpg', 1, REPORTER)] }))).toEqual({ before: 'IMG_001.jpg', after: null });
  });

  it('filename hints beat timing and authorship', () => {
    const attachments = [att('fixed-after.jpg', 0, REPORTER), att('random.jpg', 1, REPORTER), att('pump-BEFORE.jpg', 30, TECH)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'pump-BEFORE.jpg', after: 'fixed-after.jpg' });
  });

  it('preferredAfterId wins over everything, and is never the before', () => {
    const a = att('IMG_1.jpg', 0, REPORTER);
    const b = att('IMG_2.jpg', 100, TECH);
    const c = att('ghostline-after-1700.jpg', 200, TECH);
    expect(ids(classifyPhotos({ ...base, attachments: [a, b, c], preferredAfterId: b.id }))).toEqual({ before: 'IMG_1.jpg', after: 'IMG_2.jpg' });
    expect(ids(classifyPhotos({ ...base, attachments: [a, b, c], preferredAfterId: a.id }))).toEqual({ before: 'IMG_2.jpg', after: 'IMG_1.jpg' });
    // Unknown id falls back to the normal rules.
    expect(ids(classifyPhotos({ ...base, attachments: [a, b, c], preferredAfterId: 'nope' }))).toEqual({
      before: 'IMG_1.jpg',
      after: 'ghostline-after-1700.jpg',
    });
  });

  it('latest ghostline-after-* beats a newer ordinary photo', () => {
    const attachments = [
      att('IMG_1.jpg', 0, REPORTER),
      att('ghostline-after-1.jpg', 100, TECH),
      att('ghostline-after-2.jpg', 200, TECH),
      att('IMG_9.jpg', 300, TECH),
    ];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'IMG_1.jpg', after: 'ghostline-after-2.jpg' });
  });

  it('before falls back to earliest within 15 min of creation, then earliest overall', () => {
    const early = [att('late-tech.jpg', -60 * 24, TECH), att('at-creation.jpg', 10, 'other'), att('later.jpg', 500, TECH)];
    expect(ids(classifyPhotos({ ...base, attachments: early }))).toEqual({ before: 'at-creation.jpg', after: 'later.jpg' });
    const none = [att('x1.jpg', 100, TECH), att('x2.jpg', 300, TECH)];
    expect(ids(classifyPhotos({ ...base, reporterAccountId: null, attachments: none }))).toEqual({ before: 'x1.jpg', after: 'x2.jpg' });
  });

  it('extra angles shot by the same person right after the before are not the fix', () => {
    const attachments = [att('angle1.jpg', 1, REPORTER), att('angle2.jpg', 3, REPORTER), att('angle3.jpg', 5, REPORTER)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'angle1.jpg', after: null });
    attachments.push(att('fix.jpg', 60 * 5, REPORTER));
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'angle1.jpg', after: 'fix.jpg' });
  });

  it('ignores evidence cards and accepts raw Jira attachments or AttachmentMeta', () => {
    const attachments = [att('IMG_1.jpg', 0, REPORTER), att('ghostline-evidence-9.png', 500, TECH, 'image/png'), att('IMG_2.jpg', 400, TECH)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'IMG_1.jpg', after: 'IMG_2.jpg' });
    expect(ids(classifyPhotos({ ...base, attachments: attachments.map(toMeta) }))).toEqual({ before: 'IMG_1.jpg', after: 'IMG_2.jpg' });
  });

  it('a screenshot pasted into the description before the photo is attached is not the before', () => {
    // Jira names a pasted image image-YYYYMMDD-HHMMSS.png; the real photo follows 20 s later.
    const attachments = [att('image-20261220-101500.png', 0, REPORTER, 'image/png'), att('IMG_4512.jpg', 20 / 60, REPORTER)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'IMG_4512.jpg', after: null });
    // ...and the technician's later photo is still the after.
    attachments.push(att('IMG_9001.jpg', 60 * 24, TECH));
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'IMG_4512.jpg', after: 'IMG_9001.jpg' });
    // Numbered and JPEG pastes too.
    const more = [att('image-20261220-101500-1.jpg', 0, REPORTER, 'image/jpeg'), att('crack.jpg', 1, REPORTER)];
    expect(ids(classifyPhotos({ ...base, attachments: more }))).toEqual({ before: 'crack.jpg', after: null });
  });

  it('a pasted image is still the before when it is the only candidate', () => {
    const attachments = [att('image-20261220-101500.png', 0, REPORTER, 'image/png')];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'image-20261220-101500.png', after: null });
    attachments.push(att('ghostline-after-1700.jpg', 60, TECH));
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'image-20261220-101500.png', after: 'ghostline-after-1700.jpg' });
  });

  it('names that only look like pastes are ordinary photos', () => {
    const attachments = [att('my-image-20261220-101500.png', 0, REPORTER, 'image/png'), att('IMG_1.jpg', 1, REPORTER)];
    expect(ids(classifyPhotos({ ...base, attachments }))).toEqual({ before: 'my-image-20261220-101500.png', after: null });
  });
});

describe('downloadAttachment', () => {
  it('returns a Buffer of the body and asks Jira not to redirect', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    appRequest.mockResolvedValueOnce({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer, headers: { get: () => null } });
    const buf = await downloadAttachment('10042');
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect([...buf]).toEqual([...bytes]);
    expect(appRequest.mock.calls[0][0].value).toBe('/rest/api/3/attachment/content/10042?redirect=false');
  });

  it('throws with the Jira status on failure', async () => {
    appRequest.mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', text: async () => '', headers: { get: () => null } });
    await expect(downloadAttachment('1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('uploadAttachment', () => {
  it('posts a valid multipart body with the no-check header and returns meta', async () => {
    appRequest.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => [{ id: '20001', filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', size: 4, created: CREATED, author: { accountId: 'app' } }],
    });
    const data = Buffer.from([1, 2, 3, 4]);
    const meta = await uploadAttachment('FAC-1', 'ghostline-after-1.jpg', data, 'image/jpeg');
    expect(meta).toEqual({ id: '20001', filename: 'ghostline-after-1.jpg', mimeType: 'image/jpeg', size: 4, created: CREATED, authorAccountId: 'app' });

    const [route, init] = appRequest.mock.calls[0];
    expect(route.value).toBe('/rest/api/3/issue/FAC-1/attachments');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Atlassian-Token']).toBe('no-check');
    expect(init.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(init.body).toBeInstanceOf(ArrayBuffer);
    // Parse it back like a server would.
    const form = await new Response(init.body, { headers: { 'content-type': init.headers['Content-Type'] } }).formData();
    const file = form.get('file');
    expect(file.name).toBe('ghostline-after-1.jpg');
    expect(file.type).toBe('image/jpeg');
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it('sanitises file names and rejects empty uploads / failed responses', async () => {
    await expect(uploadAttachment('FAC-1', 'x.jpg', Buffer.alloc(0), 'image/jpeg')).rejects.toThrow(/empty/);
    appRequest.mockResolvedValueOnce({ ok: false, status: 413, statusText: 'Too large', text: async () => '{"errorMessages":["too big"]}' });
    await expect(uploadAttachment('FAC-1', 'a/b:c.jpg', Buffer.from([1]), 'image/jpeg')).rejects.toThrow(/too big/);
    const form = await new Response(appRequest.mock.calls[0][1].body, {
      headers: { 'content-type': appRequest.mock.calls[0][1].headers['Content-Type'] },
    }).formData();
    expect(form.get('file').name).toBe('a_b_c.jpg');
  });
});

describe('getAttachmentMediaId', () => {
  const MEDIA = '00000000-0000-4000-8000-000000000042';
  const redirect = (location) => ({ status: 303, headers: { get: (h) => (h.toLowerCase() === 'location' ? location : null) } });

  it('reads the media id from the content redirect without following it', async () => {
    appRequest.mockResolvedValueOnce(redirect(`https://api.media.atlassian.com/file/${MEDIA}/binary?token=x`));
    await expect(getAttachmentMediaId('42')).resolves.toBe(MEDIA);
    expect(appRequest.mock.calls[0][1].redirect).toBe('manual');
  });

  it('gives up on a hung request after the timeout and tries the thumbnail (review #96)', async () => {
    vi.useFakeTimers();
    try {
      appRequest.mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(new Promise(() => {}));
      const pending = getAttachmentMediaId('42');
      await vi.advanceTimersByTimeAsync(MEDIA_ID_TIMEOUT_MS * 2);
      await expect(pending).resolves.toBeNull();
      expect(appRequest).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
