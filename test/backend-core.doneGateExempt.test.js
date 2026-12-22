// The Done gate's escape hatch (src/validator/doneGate.js): the exempt label, the admin's custom exempt
// label, and the issue history that decides whether the person whose fix is judged added it themselves.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/pipeline/jira.js', () => ({
  getIssue: vi.fn(),
  getState: vi.fn(),
  requestJiraRaw: vi.fn(),
  route: (strings, ...values) => strings.reduce((out, str, i) => out + str + (i < values.length ? values[i] : ''), ''),
}));
vi.mock('../src/store/kvs.js', () => ({ getJob: vi.fn(async () => null) }));
vi.mock('../src/security/stateSeal.js', async (importOriginal) => ({ ...(await importOriginal()), readStateSeal: vi.fn(async () => null) }));
vi.mock('../src/security/capturer.js', async (importOriginal) => ({ ...(await importOriginal()), capturerOf: vi.fn(async () => null) }));
vi.mock('../src/security/exemptGrant.js', () => ({ readExemptGrant: vi.fn(async () => null) }));
vi.mock('../src/settings.js', async (importOriginal) => ({ ...(await importOriginal()), getSettings: vi.fn(async () => null) }));

const { doneGate, EXEMPT_LABEL } = await import('../src/validator/doneGate.js');
const { getIssue, getState, requestJiraRaw } = await import('../src/pipeline/jira.js');
const { readStateSeal } = await import('../src/security/stateSeal.js');
const { readExemptGrant } = await import('../src/security/exemptGrant.js');
const { getSettings, DEFAULT_SETTINGS } = await import('../src/settings.js');
const { STATUS } = await import('../src/contracts.js');

const TECH = 'acc-tech';
const REVIEWER = 'acc-reviewer';
const MANAGER = 'acc-manager';
const SELF_EXEMPT = /added by the person whose fix is being checked/;
const UNSEALED = /couldn't confirm this work item's verification record/;

const assign = (author, from, to) => ({ author: { accountId: author }, items: [{ field: 'assignee', fieldId: 'assignee', from, to }] });
const labelChange = (author, fromString, toString) => ({ author: { accountId: author }, items: [{ field: 'labels', fieldId: 'labels', fromString, toString }] });
/** History, oldest first; `total` lets a test say the history is longer than the page it returns. */
const history = (values, total = values.length) =>
  requestJiraRaw.mockImplementation(async (path, init) => {
    if (String(path).endsWith('/permissions/check')) return permissionAnswer(init);
    const startAt = Number(new URLSearchParams(String(path).split('?')[1]).get('startAt'));
    return { ok: true, json: async () => ({ startAt, total, values: startAt === 0 && total > values.length ? [] : values }) };
  });
/** Accounts Jira would say are admins (the label adder must be one). Everyone but the technician by default. */
let admins = new Set();
const permissionAnswer = (init) => {
  const b = JSON.parse(init.body);
  const yes = admins.has(b.accountId);
  return { ok: true, json: async () => ({ globalPermissions: [], projectPermissions: yes ? [{ permission: 'ADMINISTER_PROJECTS', issues: b.projectPermissions[0].issues }] : [] }) };
};
const issue = (labels, assignee = TECH) => ({ key: 'FAC-1', id: '10001', fields: { labels, attachment: [{ id: '100' }], assignee: assignee ? { accountId: assignee } : null } });

beforeEach(() => {
  vi.clearAllMocks();
  admins = new Set([REVIEWER, MANAGER]);
  getState.mockResolvedValue({ status: STATUS.BASELINED });
  readStateSeal.mockResolvedValue(null);
  getSettings.mockResolvedValue(null);
  readExemptGrant.mockResolvedValue(null);
});

describe('Done gate: the admin\'s custom exempt label', () => {
  const custom = () => getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, enforcement: { ...DEFAULT_SETTINGS.enforcement, exemptLabel: 'storm-damage' } });

  it('security: the assignee who adds the custom label themselves is still blocked, naming that label', async () => {
    custom();
    getIssue.mockResolvedValue(issue(['storm-damage']));
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', 'storm-damage')]);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
    expect(r.errorMessage).toContain('"storm-damage"');
  });

  it('a reviewer adding the custom label lets the work item through', async () => {
    custom();
    getIssue.mockResolvedValue(issue(['storm-damage']));
    history([assign(MANAGER, null, TECH), labelChange(REVIEWER, '', 'storm-damage')]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('the built-in label keeps working when the admin chose another one', async () => {
    custom();
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', EXEMPT_LABEL)]);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(SELF_EXEMPT);
  });
});

describe('Done gate: who last added the exempt label', () => {
  it('security: the last add counts. A reviewer\'s label removed and re-added by the assignee is blocked', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(REVIEWER, '', EXEMPT_LABEL), labelChange(TECH, EXEMPT_LABEL, ''), labelChange(TECH, '', EXEMPT_LABEL)]);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(SELF_EXEMPT);
  });

  it('the assignee\'s label removed and re-added by a reviewer lets it through', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', EXEMPT_LABEL), labelChange(REVIEWER, EXEMPT_LABEL, ''), labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('security: an add inside a multi-label change counts; a label that only contains the name does not', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL, 'hvac']));
    history([assign(MANAGER, null, TECH), labelChange(REVIEWER, 'hvac', `hvac ${EXEMPT_LABEL}-old`), labelChange(TECH, `hvac ${EXEMPT_LABEL}-old`, `${EXEMPT_LABEL} hvac`)]);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(SELF_EXEMPT);
    // Editing other labels while the exempt label stays is not "adding" it: the reviewer's add stands.
    history([assign(MANAGER, null, TECH), labelChange(REVIEWER, 'hvac', `hvac ${EXEMPT_LABEL}`), labelChange(TECH, `hvac ${EXEMPT_LABEL}`, `${EXEMPT_LABEL} hvac plumbing`)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('security: a history longer than one page is read from its newest page', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', EXEMPT_LABEL)], 150);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
    expect(requestJiraRaw.mock.calls.map(([p]) => p)).toEqual([
      '/rest/api/3/issue/FAC-1/changelog?startAt=0&maxResults=100',
      '/rest/api/3/issue/FAC-1/changelog?startAt=50&maxResults=100',
    ]);
  });
});

describe('Done gate: the exempt label next to a record changed outside Ghostline', () => {
  const forgedPass = { status: STATUS.PASS, verdict: { verdict: 'pass', after: { attachmentId: '100' } } };

  it('security: a hand-written pass plus a self-added label is blocked as self-exempt', async () => {
    getState.mockResolvedValue(forgedPass);
    readStateSeal.mockResolvedValue(null); // no seal under the current key...
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', EXEMPT_LABEL)]); // ...and no earlier key
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
  });

  it('without the label the same record is blocked as unsealed; a reviewer\'s label is the escape hatch', async () => {
    getState.mockResolvedValue(forgedPass);
    getIssue.mockResolvedValue(issue([]));
    history([]);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(UNSEALED);
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });
});

describe("Done gate: 'When Ghostline isn't sure: allow' needs an uncertain verdict the app wrote", () => {
  const allow = () => getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, enforcement: { ...DEFAULT_SETTINGS.enforcement, uncertainPolicy: 'allow' } });
  const uncertain = { status: STATUS.UNCERTAIN, verdict: { verdict: 'uncertain', after: { attachmentId: '100' } } };

  it('lets a sealed uncertain verdict through', async () => {
    allow();
    getIssue.mockResolvedValue(issue([]));
    getState.mockResolvedValue(uncertain);
    readStateSeal.mockResolvedValue({ status: STATUS.UNCERTAIN, afterId: '100' });
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('security: a hand-written uncertain property does not use the allow policy', async () => {
    allow();
    getIssue.mockResolvedValue(issue([]));
    history([]);
    // PUT /rest/api/3/issue/FAC-1/properties/ghostline {"status":"uncertain"} on a work item the app judged Not fixed:
    getState.mockResolvedValue({ status: STATUS.UNCERTAIN });
    readStateSeal.mockResolvedValue({ status: STATUS.FAIL, afterId: '100' });
    let r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/waiting for a reviewer/);
    // ...or on one with no seal at all.
    readStateSeal.mockResolvedValue(null);
    r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
  });

  it('security: a hand-written uncertain property does not get a self-added exempt label through', async () => {
    allow();
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(TECH, '', EXEMPT_LABEL)]);
    getState.mockResolvedValue({ status: STATUS.UNCERTAIN });
    readStateSeal.mockResolvedValue(null);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(SELF_EXEMPT);
  });

  it("with the default block policy the seal is not read for an uncertain verdict", async () => {
    getSettings.mockResolvedValue(DEFAULT_SETTINGS);
    getIssue.mockResolvedValue(issue([]));
    getState.mockResolvedValue(uncertain);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(readStateSeal).not.toHaveBeenCalled();
  });
});

describe('Done gate: the exempt label counts only when an admin added it (#490)', () => {
  const NOT_ADMIN = /only works when a project admin or Jira admin adds it/;
  const UNCONFIRMED = /couldn't confirm that a project admin or Jira admin added/;
  const OUTSIDER = 'acc-outsider';
  const withPermissionAnswer = (answer) => {
    const base = requestJiraRaw.getMockImplementation();
    requestJiraRaw.mockImplementation(async (path, init) => (String(path).endsWith('/permissions/check') ? answer(init) : base(path, init)));
  };

  it('blocks a label added by someone who is neither a project admin nor a Jira admin', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH), labelChange(OUTSIDER, '', EXEMPT_LABEL)]);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(NOT_ADMIN);
    expect(r.errorMessage).toContain(`"${EXEMPT_LABEL}"`);
  });

  it('asks Jira, as the app, about the adder on this work item, for both permissions', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    const call = requestJiraRaw.mock.calls.find(([p]) => p === '/rest/api/3/permissions/check');
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(call[1].body)).toEqual({
      accountId: REVIEWER,
      globalPermissions: ['ADMINISTER'],
      projectPermissions: [{ permissions: ['ADMINISTER_PROJECTS'], issues: [10001] }],
    });
  });

  it('a Jira admin (global ADMINISTER) counts', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(OUTSIDER, '', EXEMPT_LABEL)]);
    withPermissionAnswer(async () => ({ ok: true, json: async () => ({ globalPermissions: ['ADMINISTER'], projectPermissions: [] }) }));
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
  });

  it('security: ADMINISTER_PROJECTS on a different work item does not count', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(OUTSIDER, '', EXEMPT_LABEL)]);
    withPermissionAnswer(async () => ({ ok: true, json: async () => ({ globalPermissions: [], projectPermissions: [{ permission: 'ADMINISTER_PROJECTS', issues: [99999] }] }) }));
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(NOT_ADMIN);
  });

  it('an error, a refusal or a malformed answer is "unconfirmed" (retry guidance), never "only works when an admin adds it"', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    for (const answer of [
      async () => ({ ok: false, status: 403 }),
      async () => {
        throw new Error('network');
      },
      async () => ({ ok: true, json: async () => null }),
      async () => ({ ok: true, json: async () => ({ globalPermissions: [] }) }),
    ]) {
      withPermissionAnswer(answer);
      const r = await doneGate({ issue: { key: 'FAC-1' } });
      expect(r.result).toBe(false);
      expect(r.errorMessage).toMatch(UNCONFIRMED);
      expect(r.errorMessage).not.toMatch(NOT_ADMIN);
    }
  });

  it('isExemptAdmin returns admin, non-admin or unknown', async () => {
    const { isExemptAdmin } = await import('../src/validator/doneGate.js');
    const answer = (body) => requestJiraRaw.mockResolvedValue({ ok: true, json: async () => body });
    answer({ globalPermissions: ['ADMINISTER'], projectPermissions: [] });
    expect(await isExemptAdmin('a', 10001)).toBe('admin');
    answer({ globalPermissions: [], projectPermissions: [] });
    expect(await isExemptAdmin('a', 10001)).toBe('non-admin');
    answer({});
    expect(await isExemptAdmin('a', 10001)).toBe('unknown');
    expect(await isExemptAdmin('a', 'x')).toBe('unknown');
  });

  it('fails closed when the history is unreadable, so the adder is unknown', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    requestJiraRaw.mockResolvedValue({ ok: false, status: 500 });
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(UNCONFIRMED);
  });

  it('fails closed when the adder cannot be found in a long history', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([assign(MANAGER, null, TECH)], 700);
    expect((await doneGate({ issue: { key: 'FAC-1' } })).errorMessage).toMatch(UNCONFIRMED);
  });
});

describe('Done gate: a label added by the app\'s own account (#490)', () => {
  const APP = 'acc-ghostline-app';
  const T0 = '2026-12-20T10:00:00.000+0000';
  const AFTER = '2026-12-20T10:00:05.000+0000';
  const BEFORE = '2026-12-20T09:59:00.000+0000';
  const byApp = (accountId = APP, created = AFTER) => ({ author: { accountId, accountType: 'app' }, created, items: [{ field: 'labels', fieldId: 'labels', fromString: '', toString: EXEMPT_LABEL }] });
  const grant = (over = {}) => readExemptGrant.mockResolvedValue({ at: T0, appAccountId: APP, ...over });
  const permissionCalls = () => requestJiraRaw.mock.calls.filter(([p]) => String(p).endsWith('/permissions/check'));
  const UNCONFIRMED = /couldn't confirm that a project admin or Jira admin added/;
  const blocked = async () => {
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(UNCONFIRMED);
    expect(permissionCalls()).toHaveLength(0);
  };

  it("Ghostline's own label with a matching grant is allowed, and Jira is never asked about the app account", async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp()]);
    grant();
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    expect(readExemptGrant).toHaveBeenCalledWith('10001');
    expect(permissionCalls()).toHaveLength(0);
  });

  it('security: another app (different accountId, accountType app) adding the label on a granted item is blocked', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp('acc-other-app')]);
    grant();
    await blocked();
  });

  it('security: an app-added label on an item the app did not create (no grant) is blocked', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp()]);
    await blocked();
  });

  it('security: a grant that is missing is blocked, and so is one with no account id stored', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp()]);
    readExemptGrant.mockResolvedValue(null);
    await blocked();
    readExemptGrant.mockResolvedValue({ at: T0 });
    await blocked();
  });

  it('security: a label added before the grant was created is blocked', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp(APP, BEFORE)]);
    grant();
    await blocked();
  });

  it('security: an add with no readable time is blocked', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp(APP, null)]);
    grant();
    await blocked();
  });

  it('security: an unreadable record fails closed', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([byApp()]);
    readExemptGrant.mockRejectedValue(new Error('kvs down'));
    await blocked();
  });

  it('security: a human non-admin is blocked even when the work item has a record', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    grant();
    history([labelChange('acc-outsider', '', EXEMPT_LABEL)]);
    const r = await doneGate({ issue: { key: 'FAC-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).toMatch(/only works when a project admin or Jira admin adds it/);
  });

  it('a human admin is allowed without a record', async () => {
    getIssue.mockResolvedValue(issue([EXEMPT_LABEL]));
    history([labelChange(REVIEWER, '', EXEMPT_LABEL)]);
    expect(await doneGate({ issue: { key: 'FAC-1' } })).toEqual({ result: true });
    expect(readExemptGrant).not.toHaveBeenCalled();
  });
});
