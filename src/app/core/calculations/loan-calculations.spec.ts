import { describe, expect, it } from 'vitest';

import {
  calculateLoanSummary,
  firstDueOn,
  futureLoanStartError,
  isSundayDate,
  sundayLoanStartError,
} from './loan-calculations';

describe('calculateLoanSummary', () => {
  it('matches the Postgres schedule when the installment ends in half a cent', () => {
    expect(calculateLoanSummary(111, 20, 16)).toEqual({
      totalAmount: 133.2,
      baseInstallmentAmount: 8.33,
      lastInstallmentAmount: 8.25,
    });
    expect(calculateLoanSummary(117, 10, 4)).toEqual({
      totalAmount: 128.7,
      baseInstallmentAmount: 32.18,
      lastInstallmentAmount: 32.16,
    });
  });

  it('splits the requirement example into equal installments', () => {
    expect(calculateLoanSummary(500, 20, 24)).toEqual({
      totalAmount: 600,
      baseInstallmentAmount: 25,
      lastInstallmentAmount: 25,
    });
  });
});

describe('firstDueOn', () => {
  it('starts a daily Saturday loan on Monday because Sunday is not collectible', () => {
    expect(firstDueOn('2026-10-31', 'daily')).toBe('2026-11-02');
  });

  it('keeps Saturday as a collectible day for a daily Friday loan', () => {
    expect(firstDueOn('2026-10-30', 'daily')).toBe('2026-10-31');
  });

  it('starts a weekly loan seven days after disbursement', () => {
    expect(firstDueOn('2026-10-31', 'weekly')).toBe('2026-11-07');
  });

  it('starts a monthly loan one calendar month later', () => {
    expect(firstDueOn('2026-10-31', 'monthly')).toBe('2026-11-30');
  });

  it('moves a monthly Sunday due date forward to Monday within the same month', () => {
    expect(firstDueOn('2026-10-15', 'monthly')).toBe('2026-11-16');
  });

  it('moves a month-end Sunday backward when Monday belongs to the next month', () => {
    expect(firstDueOn('2027-01-31', 'monthly')).toBe('2027-02-27');
  });

  it('preserves invalid input so the form validation can report it', () => {
    expect(firstDueOn('', 'daily')).toBe('');
  });
});

describe('futureLoanStartError', () => {
  it('accepts today and earlier days, whose cash days already exist', () => {
    expect(futureLoanStartError('2026-12-12', '2026-12-12')).toBeUndefined();
    expect(futureLoanStartError('2026-12-11', '2026-12-12')).toBeUndefined();
  });

  it('rejects a start date after today', () => {
    expect(futureLoanStartError('2026-12-13', '2026-12-12')).toEqual({
      kind: 'futureDate',
      message: 'La fecha del préstamo no puede ser posterior a hoy.',
    });
  });

  it('leaves an empty date to the required validation', () => {
    expect(futureLoanStartError('', '2026-12-12')).toBeUndefined();
  });
});

describe('sundayLoanStartError', () => {
  it('rejects a Sunday start date, because there are no collections on Sundays', () => {
    expect(isSundayDate('2026-12-27')).toBe(true);
    expect(sundayLoanStartError('2026-12-27')).toEqual({
      kind: 'sundayDate',
      message: 'La fecha del préstamo no puede ser domingo.',
    });
  });

  it('accepts Monday to Saturday', () => {
    for (const day of ['2026-12-21', '2026-12-23', '2026-12-26', '2026-12-28']) {
      expect(sundayLoanStartError(day)).toBeUndefined();
    }
  });

  it('leaves an empty or malformed date to the other validations', () => {
    expect(sundayLoanStartError('')).toBeUndefined();
    expect(isSundayDate('27/12/2026')).toBe(false);
  });
});
