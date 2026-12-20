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
vi.mock('../src/settings.js', async (importOriginal) => ({ ...(await importOriginal()), getSettings: vi.fn(async () => null) }));

const { doneGate, EXEMPT_LABEL } = await import('../src/validator/doneGate.js');
const { getIssue, getState, requestJiraRaw } = await import('../src/pipeline/jira.js');
const { readStateSeal } = await import('../src/security/stateSeal.js');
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
  requestJiraRaw.mockImplementation(async (path) => {
    const startAt = Number(new URLSearchParams(String(path).split('?')[1]).get('startAt'));
    return { ok: true, json: async () => ({ startAt, total, values: startAt === 0 && total > values.length ? [] : values }) };
  });
const issue = (labels, assignee = TECH) => ({ key: 'FAC-1', id: '10001', fields: { labels, attachment: [{ id: '100' }], assignee: assignee ? { accountId: assignee } : null } });

beforeEach(() => {
  vi.clearAllMocks();
  getState.mockResolvedValue({ status: STATUS.BASELINED });
  readStateSeal.mockResolvedValue(null);
  getSettings.mockResolvedValue(null);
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
