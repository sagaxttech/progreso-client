import { LoanFrequency } from '../models/loan.model';
import { currentLimaDate } from './date-time';
import { roundMoney } from './money';

export interface LoanSummary {
  totalAmount: number;
  baseInstallmentAmount: number;
  lastInstallmentAmount: number;
}

export function calculateLoanSummary(
  principal: number,
  interestRate: number,
  installmentCount: number,
): LoanSummary {
  if (principal <= 0 || interestRate < 0 || installmentCount <= 0) {
    return { totalAmount: 0, baseInstallmentAmount: 0, lastInstallmentAmount: 0 };
  }

  const totalAmount = roundMoney(principal + (principal * interestRate) / 100);
  const baseInstallmentAmount = roundMoney(totalAmount / installmentCount);
  const lastInstallmentAmount = roundMoney(
    totalAmount - baseInstallmentAmount * (installmentCount - 1),
  );

  return { totalAmount, baseInstallmentAmount, lastInstallmentAmount };
}

export function firstDueOn(startedOn: string, frequency: LoanFrequency): string {
  const date = new Date(`${startedOn}T00:00:00`);
  if (Number.isNaN(date.getTime())) return startedOn;

  if (frequency === 'daily') {
    date.setDate(date.getDate() + 1);
    while (date.getDay() === 0) {
      date.setDate(date.getDate() + 1);
    }
  } else if (frequency === 'weekly') {
    date.setDate(date.getDate() + 7);
  } else {
    const installmentDay = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    const targetMonth = date.getMonth();
    const lastDayOfTargetMonth = new Date(date.getFullYear(), targetMonth + 1, 0).getDate();
    date.setDate(Math.min(installmentDay, lastDayOfTargetMonth));

    if (date.getDay() === 0) {
      date.setDate(date.getDate() + 1);
      if (date.getMonth() !== targetMonth) {
        date.setDate(date.getDate() - 2);
      }
    }
  }

  return toDateInput(date);
}

export function toDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * A loan's disbursement counts in the cash day of its start date, so a loan cannot start after
 * today in Lima. Mirrors the `Loan start date cannot be in the future` check of the loan RPCs.
 */
export function futureLoanStartError(startedOn: string, today = currentLimaDate()) {
  return startedOn && startedOn > today
    ? { kind: 'futureDate', message: 'La fecha del préstamo no puede ser posterior a hoy.' }
    : undefined;
}

/** `isoDate` is a calendar date (`YYYY-MM-DD`), so its weekday does not depend on the device zone. */
export function isSundayDate(isoDate: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return false;

  const [, year, month, day] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay() === 0;
}

/**
 * No collections and no loans happen on Sundays. Mirrors the `Loan start date cannot be a Sunday`
 * check of the loan RPCs.
 */
export function sundayLoanStartError(startedOn: string) {
  return isSundayDate(startedOn)
    ? { kind: 'sundayDate', message: 'La fecha del préstamo no puede ser domingo.' }
    : undefined;
}
