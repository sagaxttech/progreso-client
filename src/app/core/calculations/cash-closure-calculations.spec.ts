import { CashDayBreakdown, CashDayLoan } from '../models/cash-closure.model';
import {
  calculateClosureDifference,
  calculateExpectedCash,
  calculateTotalCollected,
  emptyCashDayBreakdown,
  summarizeCashDay,
  summarizeDayLoans,
} from './cash-closure-calculations';

function breakdown(partial: Partial<CashDayBreakdown>): CashDayBreakdown {
  return { ...emptyCashDayBreakdown('collector-1', '2026-12-10'), ...partial };
}

function dayLoan(partial: Partial<CashDayLoan>): CashDayLoan {
  return {
    movementId: 'movement-1',
    loanId: 'loan-1',
    customerId: 'customer-1',
    customerName: 'Cliente',
    isRenewal: false,
    principalAmount: 0,
    cashAmount: 0,
    renewedBalanceAmount: 0,
    voidedSameDay: false,
    loanStatus: 'active',
    occurredAt: '2026-12-26T14:00:00Z',
    ...partial,
  };
}

describe('cash closure calculations', () => {
  it('shows collections net of the payments voided the same day', () => {
    const day = breakdown({
      openingAmount: 200,
      cashCollectedAmount: 1617,
      voidedCashAmount: 280,
      sameDayVoidedCashAmount: 280,
      yapeCollectedAmount: 50,
      sameDayVoidedDigitalAmount: 50,
      loanDisbursementAmount: 600,
      operatingExpenseAmount: 117,
    });

    expect(summarizeCashDay(day)).toEqual({
      netCashCollected: 1337,
      netDigitalCollected: 0,
      totalCollected: 1337,
      netLoanDisbursement: 600,
      renewedBalance: 0,
      loanCapital: 600,
      validatedDayAdjustment: 0,
      expectedCash: 820,
    });
  });

  it('presents a renewal gross, like the sheet, without changing the expected cash', () => {
    // A renewal of 400 delivered 119: the other 281 paid off the previous loan's balance.
    // A loan of 200 was voided the same day.
    const day = breakdown({
      openingAmount: 1600,
      cashCollectedAmount: 300,
      yapeCollectedAmount: 50,
      loanDisbursementAmount: 1719,
      loanVoidAmount: 200,
      sameDayLoanVoidAmount: 200,
      renewedBalanceAmount: 281,
    });

    const summary = summarizeCashDay(day);

    expect(summary.netLoanDisbursement).toBe(1519);
    expect(summary.renewedBalance).toBe(281);
    expect(summary.loanCapital).toBe(1800);
    expect(summary.totalCollected).toBe(631);
    expect(summary.expectedCash).toBe(
      summarizeCashDay({ ...day, renewedBalanceAmount: 0 }).expectedCash,
    );
    expect(summary.expectedCash).toBe(381);
    expect(
      day.openingAmount +
        summary.netCashCollected +
        summary.renewedBalance -
        summary.loanCapital -
        day.operatingExpenseAmount +
        summary.validatedDayAdjustment,
    ).toBe(summary.expectedCash);
  });

  it('totals the day loans without the ones voided the same day', () => {
    const loans = [
      dayLoan({
        movementId: 'renewal',
        isRenewal: true,
        principalAmount: 400,
        cashAmount: 119,
        renewedBalanceAmount: 281,
      }),
      dayLoan({ movementId: 'new', principalAmount: 1400, cashAmount: 1400 }),
      dayLoan({
        movementId: 'voided',
        principalAmount: 200,
        cashAmount: 200,
        voidedSameDay: true,
        loanStatus: 'voided',
      }),
      // Voided on a later day because this day was already validated: it still counts here.
      dayLoan({
        movementId: 'voided-later',
        principalAmount: 50.5,
        cashAmount: 50.5,
        loanStatus: 'voided',
      }),
    ];

    expect(summarizeDayLoans(loans)).toEqual({
      count: 3,
      principal: 1850.5,
      renewedBalance: 281,
      cash: 1569.5,
    });
    expect(summarizeDayLoans([])).toEqual({ count: 0, principal: 0, renewedBalance: 0, cash: 0 });
  });

  it('gives back the cash of voided loans and keeps voids of validated days as an adjustment', () => {
    const day = breakdown({
      openingAmount: 100,
      cashCollectedAmount: 300,
      // 30 voided from this day's payments and 15 from a payment of a validated day.
      voidedCashAmount: 45,
      sameDayVoidedCashAmount: 30,
      loanDisbursementAmount: 250,
      // 100 from a loan disbursed this day and 50 from a loan of a validated day.
      loanVoidAmount: 150,
      sameDayLoanVoidAmount: 100,
      operatingExpenseAmount: 20,
    });

    const summary = summarizeCashDay(day);

    expect(summary.netCashCollected).toBe(270);
    expect(summary.netLoanDisbursement).toBe(150);
    expect(summary.validatedDayAdjustment).toBe(35);
    expect(summary.expectedCash).toBe(235);
    expect(
      day.openingAmount +
        summary.netCashCollected -
        summary.netLoanDisbursement -
        day.operatingExpenseAmount +
        summary.validatedDayAdjustment,
    ).toBe(summary.expectedCash);
  });

  it('never counts digital collections as cash to deliver', () => {
    const day = breakdown({
      yapeCollectedAmount: 80,
      plinCollectedAmount: 20,
      transferCollectedAmount: 10,
      sameDayVoidedDigitalAmount: 10,
    });

    expect(calculateExpectedCash(day)).toBe(0);
    expect(calculateTotalCollected(day)).toBe(100);
  });

  it('recomputes the difference of a submitted closure when the expected cash changes', () => {
    // Submitted with S/ 1,580 expected; voiding a S/ 1,500 opening leaves S/ 80 expected.
    const submitted = {
      status: 'submitted' as const,
      deliveredAmount: 80.1,
      differenceAmount: -1499.9,
    };

    expect(calculateClosureDifference(submitted, 80)).toBe(0.1);
    expect(calculateClosureDifference(submitted, 230.3)).toBe(-150.2);
  });

  it('keeps the difference a closure was validated with', () => {
    const validated = { status: 'validated' as const, deliveredAmount: 230, differenceAmount: -5 };

    expect(calculateClosureDifference(validated, 230)).toBe(-5);
  });
});
