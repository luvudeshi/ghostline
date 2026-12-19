// static/admin/src/lib/budget.js budgetLine. New cases beyond test/ui-admin.budget.test.js: no arguments,
// string and negative values, rounding in the text, the under-80% rest line, and lines with no month.
import { describe, it, expect } from 'vitest';
import { budgetLine, BUDGET_WARN_FRACTION } from '../static/admin/src/lib/budget.js';

describe('budgetLine', () => {
  it('warns from 80 percent', () => {
    expect(BUDGET_WARN_FRACTION).toBe(0.8);
  });

  it('with no arguments: no budget', () => {
    expect(budgetLine()).toEqual({ tone: 'idle', warn: false, paused: false, head: 'No monthly AI budget.', rest: 'Claude use on this site is not capped.' });
  });

  it('a negative, missing or unreadable budget means no budget', () => {
    for (const budgetUsd of [-5, null, undefined, 'abc', NaN, Infinity]) {
      expect(budgetLine({ spentUsd: 10, budgetUsd }).head).toBe('No monthly AI budget.');
    }
  });

  it('reads a budget and spend given as strings', () => {
    expect(budgetLine({ spentUsd: '5', budgetUsd: '40' }).head).toBe('This month: $5.00 of $40.');
  });

  it('an empty or negative spend is treated as unreadable', () => {
    for (const spentUsd of ['', -1, 'x', undefined]) {
      const l = budgetLine({ spentUsd, budgetUsd: 40 });
      expect(l).toMatchObject({ tone: 'idle', warn: false, paused: false, head: 'Monthly AI budget: $40.' });
      expect(l.rest).toBe('This month’s spend could not be read; the visual check keeps running.');
    }
  });

  it('a zero spend is a normal line', () => {
    expect(budgetLine({ spentUsd: 0, budgetUsd: 40 })).toEqual({
      tone: 'idle',
      warn: false,
      paused: false,
      head: 'This month: $0.00 of $40.',
      rest: 'At $40 the visual check pauses until next month.',
    });
  });

  it('rounds the budget to whole dollars and the spend to cents', () => {
    expect(budgetLine({ spentUsd: 1.005, budgetUsd: 39.6 }).head).toBe('This month: $1.00 of $40.');
    expect(budgetLine({ spentUsd: 2.346, budgetUsd: 10.4 }).head).toBe('This month: $2.35 of $10.');
  });

  it('floors the percent used in the warning', () => {
    expect(budgetLine({ spentUsd: 39.99, budgetUsd: 40, month: '2027-03' }).rest).toBe(
      '99% used. At $40 the visual check pauses until April 1; photo checks keep running.',
    );
  });

  it('leaves out the resume date when the month is unknown', () => {
    expect(budgetLine({ spentUsd: 35, budgetUsd: 40 }).rest).toBe('87% used. At $40 the visual check pauses; photo checks keep running.');
    expect(budgetLine({ spentUsd: 40, budgetUsd: 40 }).rest).toBe(
      'The visual check is paused: new verdicts go to a reviewer, and photo checks keep running. Raise the budget to resume now.',
    );
  });

  it('pauses at exactly the budget', () => {
    expect(budgetLine({ spentUsd: 40, budgetUsd: 40, month: '2026-12' })).toMatchObject({ tone: 'fail', warn: true, paused: true });
  });
});
