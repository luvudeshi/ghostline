// #80: the admin Usage section's budget line (static/admin/src/lib/budget.js).
import { describe, it, expect } from 'vitest';
import { budgetLine, nextMonthStart } from '../static/admin/src/lib/budget.js';

describe('budgetLine', () => {
  it('under 80%: a plain line with the spend against the budget', () => {
    const l = budgetLine({ spentUsd: 19.68, budgetUsd: 40, month: '2027-01' });
    expect(l).toMatchObject({ tone: 'idle', warn: false, paused: false, head: 'This month: $19.68 of $40.' });
  });
  it('from 80%: the review warning, with the date the visual check resumes', () => {
    const l = budgetLine({ spentUsd: 34.2, budgetUsd: 40, month: '2026-12' });
    expect(l).toMatchObject({ tone: 'review', warn: true, paused: false, head: 'This month: $34.20 of $40.' });
    expect(l.rest).toBe('85% used. At $40 the visual check pauses until January 1; photo checks keep running.');
    expect(budgetLine({ spentUsd: 32, budgetUsd: 40 }).warn).toBe(true);
    expect(budgetLine({ spentUsd: 31.99, budgetUsd: 40 }).warn).toBe(false);
  });
  it('at the budget: paused', () => {
    const l = budgetLine({ spentUsd: 40.3, budgetUsd: 40, month: '2027-01' });
    expect(l).toMatchObject({ tone: 'fail', warn: true, paused: true });
    expect(l.rest).toContain('paused until February 1');
  });
  it('no budget, or an unreadable spend, never warns', () => {
    expect(budgetLine({ spentUsd: 500, budgetUsd: 0 })).toMatchObject({ warn: false, head: 'No monthly AI budget.' });
    expect(budgetLine({ spentUsd: null, budgetUsd: 40 })).toMatchObject({ warn: false, head: 'Monthly AI budget: $40.' });
  });
  it('nextMonthStart', () => {
    expect(nextMonthStart('2026-12')).toBe('January 1');
    expect(nextMonthStart('bad')).toBeNull();
  });
});
