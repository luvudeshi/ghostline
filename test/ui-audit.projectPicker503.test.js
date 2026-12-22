// #503 item 12: the project list stops at 500, and a link to a project outside it used to open another project
// without a word. The lookups are pure; the page wiring is pinned as source (static/* has no DOM harness in CI).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { addMissingProjects, linkNotice, withProject } from '../static/audit/src/lib/projects.js';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@forge/bridge', () => ({ invoke, router: { open: vi.fn() } }));
const { api: gadgetApi } = await import('../static/gadget/src/api.js');

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const FAC = { key: 'FAC', name: 'Facilities' };
const ZOO = { key: 'ZOO', name: 'Zoo upkeep' };

beforeEach(() => invoke.mockReset());

describe('audit page: a project outside the list', () => {
  it('looks up only the keys the list lacks, once each', async () => {
    const find = vi.fn(async () => ZOO);
    const r = await addMissingProjects([FAC], ['ZOO', 'FAC', null, 'ZOO'], find);
    expect(find.mock.calls).toEqual([['ZOO']]);
    expect(r).toEqual({ projects: [FAC, ZOO], failed: {} });
  });

  it('keeps the list and the reason when a key cannot be opened', async () => {
    const find = async (key) => Promise.reject(new Error(`Project ${key} wasn't found, or you don't have access to it.`));
    const r = await addMissingProjects([FAC], ['NOPE'], find);
    expect(r.projects).toEqual([FAC]);
    expect(linkNotice('NOPE', r.failed, FAC)).toBe("Project NOPE wasn't found, or you don't have access to it. Showing Facilities (FAC) instead.");
    expect(linkNotice('NOPE', r.failed, undefined)).toBe("Project NOPE wasn't found, or you don't have access to it.");
    expect(linkNotice('FAC', r.failed, FAC)).toBeNull();
    expect(linkNotice(null, r.failed, FAC)).toBeNull();
  });

  it('adds a project once', () => {
    expect(withProject([FAC], FAC)).toEqual([FAC]);
    expect(withProject([FAC], ZOO)).toEqual([FAC, ZOO]);
  });

  it('the page shows the notice, and the key form when the list was cut', () => {
    const app = read('static/audit/src/App.jsx');
    expect(app).toContain('{projectsCut && <ProjectKeyForm onOpen={openByKey} />}');
    expect(app).toContain('<span className="banner__text">{projectNotice}</span>');
  });
});

describe('gadget settings: the saved project is kept when the list was cut', () => {
  const answer = (listed, find) => invoke.mockImplementation(async (name) => (name === 'listProjects' ? listed : find));

  it('looks the saved project up by key', async () => {
    answer({ projects: [FAC], truncated: true }, ZOO);
    expect(await gadgetApi.projectOptions('ZOO')).toEqual({ projects: [FAC, ZOO], truncated: true });
  });

  it('leaves it out when it cannot be opened, or when nothing was cut', async () => {
    answer({ projects: [FAC], truncated: true }, { error: 'gone' });
    expect(await gadgetApi.projectOptions('ZOO')).toEqual({ projects: [FAC], truncated: true });
    answer({ projects: [FAC], truncated: false }, ZOO);
    expect(await gadgetApi.projectOptions('ZOO')).toEqual({ projects: [FAC], truncated: false });
  });

  it('the settings form offers the key field, and Enter in it does not save the form', () => {
    expect(read('static/gadget/src/components/ConfigForm.jsx')).toContain('.projectOptions(initial?.projectKey)');
    expect(read('static/gadget/src/components/ProjectKeyField.jsx')).toMatch(/e\.key !== 'Enter'\) return;\s+e\.preventDefault\(\);/);
  });
});
