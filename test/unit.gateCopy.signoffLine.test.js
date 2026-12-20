// static/admin/src/lib/gateCopy.js signoffLine. New cases beyond test/ui-admin.gateCopy.test.js: no
// projects chosen, a missing projects list, one project, and the exact every-project line.
import { describe, it, expect, vi } from 'vitest';
import { signoffLine } from '../static/admin/src/lib/gateCopy.js';

const listKeys = (k) => (k.length ? (k.length === 1 ? k[0] : `${k.slice(0, -1).join(', ')} and ${k[k.length - 1]}`) : '');

describe('signoffLine', () => {
  it('every project: the exact line', () => {
    expect(signoffLine({ allProjects: true, projects: ['FAC'] }, listKeys)).toBe(
      'Done waits for an after photo that shows the fix in every project whose workflow has the rule.',
    );
  });

  it('every project does not list the keys', () => {
    const lk = vi.fn(listKeys);
    signoffLine({ allProjects: true, projects: ['FAC'] }, lk);
    expect(lk).not.toHaveBeenCalled();
  });

  it('one project', () => {
    expect(signoffLine({ allProjects: false, projects: ['FAC'] }, listKeys)).toBe(
      'Done waits for an after photo that shows the fix in FAC, on workflows that have the rule.',
    );
  });

  it('three projects use the list wording', () => {
    expect(signoffLine({ allProjects: false, projects: ['A', 'B', 'C'] }, listKeys)).toBe(
      'Done waits for an after photo that shows the fix in A, B and C, on workflows that have the rule.',
    );
  });

  it('no projects chosen: a general line', () => {
    expect(signoffLine({ allProjects: false, projects: [] }, listKeys)).toBe(
      'Done waits for an after photo that shows the fix in the projects you choose, on workflows that have the rule.',
    );
  });

  it('a missing projects list is treated as empty', () => {
    const lk = vi.fn(listKeys);
    expect(signoffLine({ allProjects: false }, lk)).toMatch(/in the projects you choose/);
    expect(lk).toHaveBeenCalledWith([]);
  });
});
