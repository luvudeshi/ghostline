import { describe, it, expect, vi } from 'vitest';

vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } }));

const { isEnforcedFor } = await import('../src/settings.js');

describe('isEnforcedFor edge cases', () => {
  it('enforces when settings or enforcement are missing', () => {
    expect(isEnforcedFor(null, 'FAC')).toBe(true);
    expect(isEnforcedFor({}, 'FAC')).toBe(true);
  });

  it('enforces everywhere unless allProjects is exactly false', () => {
    expect(isEnforcedFor({ enforcement: { allProjects: true, projects: [] } }, 'FAC')).toBe(true);
    expect(isEnforcedFor({ enforcement: { projects: [] } }, 'FAC')).toBe(true);
    expect(isEnforcedFor({ enforcement: { allProjects: 0, projects: [] } }, 'FAC')).toBe(true);
  });

  it('fails closed for an empty project key', () => {
    const s = { enforcement: { allProjects: false, projects: [] } };
    expect(isEnforcedFor(s, '')).toBe(true);
    expect(isEnforcedFor(s, undefined)).toBe(true);
  });

  it('upper-cases the project key before matching', () => {
    const s = { enforcement: { allProjects: false, projects: ['FAC'] } };
    expect(isEnforcedFor(s, 'fac')).toBe(true);
  });

  it('does not upper-case the stored list', () => {
    const s = { enforcement: { allProjects: false, projects: ['fac'] } };
    expect(isEnforcedFor(s, 'FAC')).toBe(false);
  });

  it('treats a missing project list as empty', () => {
    expect(isEnforcedFor({ enforcement: { allProjects: false } }, 'FAC')).toBe(false);
  });
});
