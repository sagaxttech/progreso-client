import { CashClosure, CashDayBreakdown, CashDayLoan } from '../models/cash-closure.model';
import { roundMoney } from './money';

export function emptyCashDayBreakdown(collectorId: string, businessDate: string): CashDayBreakdown {
  return {
    collectorId,
    businessDate,
    openingAmount: 0,
    allowanceAmount: 0,
    cashCollectedAmount: 0,
    yapeCollectedAmount: 0,
    plinCollectedAmount: 0,
    transferCollectedAmount: 0,
    voidedCashAmount: 0,
    sameDayVoidedCashAmount: 0,
    sameDayVoidedDigitalAmount: 0,
    loanDisbursementAmount: 0,
    loanVoidAmount: 0,
    sameDayLoanVoidAmount: 0,
    operatingExpenseAmount: 0,
    renewedBalanceAmount: 0,
  };
}

/**
 * Expected cash = opening + allowances + cash collections - voided cash collections
 *   - cash loan disbursements + voided loans - approved cash operating expenses.
 * Allowances are only the legacy viático inflows left on validated days: since
 * `20261227011500_operating_expenses_replace_allowances.sql` a viático is an operating expense.
 *
 * Mirrors `private.collector_expected_cash` (latest definition in
 * `supabase/migrations/20261211032139_cash_void_original_day.sql`) exactly — keep both in sync.
 * Digital collections (yape/plin/transfer) never touch the physical cash the collector must
 * deliver, so they are deliberately excluded here.
 */
export function calculateExpectedCash(breakdown: CashDayBreakdown): number {
  return roundMoney(
    breakdown.openingAmount +
      breakdown.allowanceAmount +
      breakdown.cashCollectedAmount -
      breakdown.voidedCashAmount -
      breakdown.loanDisbursementAmount +
      breakdown.loanVoidAmount -
      breakdown.operatingExpenseAmount,
  );
}

/** Cash collected on the day, without the payments of that day that were voided. */
export function calculateNetCashCollected(breakdown: CashDayBreakdown): number {
  return roundMoney(breakdown.cashCollectedAmount - breakdown.sameDayVoidedCashAmount);
}

/**
 * Delivered minus expected cash, the sign of `cash_closures.difference_amount`. The stored
 * difference is a snapshot of the submission; until the closure is validated, an opening voided or
 * an expense approved still changes the expected cash, so the difference is recomputed with it.
 */
export function calculateClosureDifference(
  closure: Pick<CashClosure, 'status' | 'deliveredAmount' | 'differenceAmount'>,
  expectedCash: number,
): number {
  if (closure.status === 'validated') return roundMoney(closure.differenceAmount);
  return roundMoney(closure.deliveredAmount - expectedCash);
}

/** Yape, Plin and transfers collected on the day, without the voided payments of that day. */
export function calculateNetDigitalCollected(breakdown: CashDayBreakdown): number {
  return roundMoney(
    breakdown.yapeCollectedAmount +
      breakdown.plinCollectedAmount +
      breakdown.transferCollectedAmount -
      breakdown.sameDayVoidedDigitalAmount,
  );
}

/**
 * Payments of every method, net of the voided payments of the day. The closure screens also add
 * the balances paid off by renewals (see `summarizeCashDay`).
 */
export function calculateTotalCollected(breakdown: CashDayBreakdown): number {
  return roundMoney(calculateNetCashCollected(breakdown) + calculateNetDigitalCollected(breakdown));
}

/** Loans disbursed on the day, without the ones voided afterwards. */
export function calculateNetLoanDisbursement(breakdown: CashDayBreakdown): number {
  return roundMoney(breakdown.loanDisbursementAmount - breakdown.sameDayLoanVoidAmount);
}

/**
 * Cash effect of voids whose original day was already validated, so they were booked on the day
 * of the void instead. Negative for voided cash payments, positive for voided loans.
 */
export function calculateValidatedDayAdjustment(breakdown: CashDayBreakdown): number {
  return roundMoney(
    breakdown.loanVoidAmount -
      breakdown.sameDayLoanVoidAmount -
      (breakdown.voidedCashAmount - breakdown.sameDayVoidedCashAmount),
  );
}

/**
 * Figures of the cash closure screens for one collector's day. Renewals are shown gross, like the
 * office's sheet: the loans line is the capital lent, and the balance a renewal carried from the
 * previous loan counts as collected, because the new loan paid that balance off. They add up to
 * the expected cash:
 * opening + allowances + net cash collected + renewed balance - loan capital - expenses + adjustment.
 *
 * A renewal only delivers its principal minus the carried balance, so
 * loanCapital = netLoanDisbursement + renewedBalance: the carried balance cancels out and the
 * expected cash still counts only the cash that entered or left the box. `totalCollected` (every
 * payment method plus the renewed balance) is higher than the route's "Cobrado" and Analíticas'
 * collections, which only count payments, on days with a renewal that carried a balance.
 */
export interface CashDaySummary {
  netCashCollected: number;
  netDigitalCollected: number;
  totalCollected: number;
  netLoanDisbursement: number;
  renewedBalance: number;
  loanCapital: number;
  validatedDayAdjustment: number;
  expectedCash: number;
}

export function summarizeCashDay(breakdown: CashDayBreakdown): CashDaySummary {
  const netLoanDisbursement = calculateNetLoanDisbursement(breakdown);
  const renewedBalance = roundMoney(breakdown.renewedBalanceAmount);

  return {
    netCashCollected: calculateNetCashCollected(breakdown),
    netDigitalCollected: calculateNetDigitalCollected(breakdown),
    totalCollected: roundMoney(calculateTotalCollected(breakdown) + renewedBalance),
    netLoanDisbursement,
    renewedBalance,
    loanCapital: roundMoney(netLoanDisbursement + renewedBalance),
    validatedDayAdjustment: calculateValidatedDayAdjustment(breakdown),
    expectedCash: calculateExpectedCash(breakdown),
  };
}

/** Totals of the day's loans list. Loans voided on their own day are listed but not counted. */
export interface CashDayLoansTotals {
  count: number;
  principal: number;
  renewedBalance: number;
  cash: number;
}

export function summarizeDayLoans(loans: readonly CashDayLoan[]): CashDayLoansTotals {
  const counted = loans.filter((loan) => !loan.voidedSameDay);

  return {
    count: counted.length,
    principal: roundMoney(counted.reduce((total, loan) => total + loan.principalAmount, 0)),
    renewedBalance: roundMoney(
      counted.reduce((total, loan) => total + loan.renewedBalanceAmount, 0),
    ),
    cash: roundMoney(counted.reduce((total, loan) => total + loan.cashAmount, 0)),
  };
}
