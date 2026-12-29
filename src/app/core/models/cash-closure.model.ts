import { LoanStatus } from './loan.model';

export type CashClosureStatus = 'draft' | 'submitted' | 'validated';

export type CashExpenseCategory = 'fuel' | 'tolls' | 'fares' | 'parking' | 'meals' | 'other';

export type CashExpenseStatus = 'pending' | 'approved' | 'rejected';

export type CashExpenseRealtimeStatus = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

export interface CashExpenseChange {
  eventType: 'INSERT' | 'UPDATE';
  businessDate: string;
  status: CashExpenseStatus;
}

/**
 * Per collector, per business-date aggregate of `cash_movements`, mirroring
 * `public.collector_cash_day_breakdown`. All amounts are always >= 0; signs
 * are applied by `calculateExpectedCash` (see
 * `core/calculations/cash-closure-calculations.ts`), not here.
 *
 * A reversal belongs to the cash day of the movement it reverses unless that day was already
 * validated; then it is booked on the day of the void. The `sameDay*` amounts are the reversals
 * of movements of this same day, so `total - sameDay` is the adjustment of validated days.
 *
 * `allowanceAmount` only holds allowance inflows booked on a validated day before
 * 20261227011500: since then an allowance (viático) is an operating expense, so it is normally 0.
 */
export interface CashDayBreakdown {
  collectorId: string;
  businessDate: string;
  openingAmount: number;
  allowanceAmount: number;
  cashCollectedAmount: number;
  yapeCollectedAmount: number;
  plinCollectedAmount: number;
  transferCollectedAmount: number;
  /** Every cash payment void booked on this day. */
  voidedCashAmount: number;
  sameDayVoidedCashAmount: number;
  sameDayVoidedDigitalAmount: number;
  loanDisbursementAmount: number;
  /** Every voided loan booked on this day: it gives back its disbursed cash. */
  loanVoidAmount: number;
  sameDayLoanVoidAmount: number;
  operatingExpenseAmount: number;
  /**
   * Balance of the renewed loans carried into the renewals disbursed this day: part of their
   * capital that never left the box. Renewals voided on the same day are left out.
   */
  renewedBalanceAmount: number;
}

/** One loan disbursement of a collector's cash day, from `public.collector_cash_day_loans`. */
export interface CashDayLoan {
  movementId: string;
  loanId: string | null;
  customerId: string | null;
  /** Null when RLS hides the customer. */
  customerName: string | null;
  /** It renewed a previous loan and carried that loan's unpaid balance into its principal. */
  isRenewal: boolean;
  /** Capital lent: the cash delivered plus the balance carried from the renewed loan. */
  principalAmount: number;
  /** Cash that left the box. */
  cashAmount: number;
  renewedBalanceAmount: number;
  /** Voided on its own cash day: still listed, but left out of the day's totals. */
  voidedSameDay: boolean;
  loanStatus: LoanStatus | null;
  occurredAt: string;
}

export interface CashClosure {
  id: string;
  collectorId: string;
  businessDate: string;
  expectedAmount: number;
  deliveredAmount: number;
  differenceAmount: number;
  status: CashClosureStatus;
  observation: string | null;
  submittedAt: string | null;
  validatedAt: string | null;
  validatedBy: string | null;
}

export interface CashExpense {
  id: string;
  collectorId: string;
  businessDate: string;
  category: CashExpenseCategory;
  amount: number;
  description: string | null;
  status: CashExpenseStatus;
  cashMovementId: string | null;
  requestedBy: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

/** Full picture of one collector's day: used by both the admin overview and the collector's own screen. */
export interface CollectorCashDay {
  collectorId: string;
  /** Populated by `listDay` (admin overview); left empty by `getOwnDay` (the collector already knows who they are). */
  collectorName: string;
  businessDate: string;
  breakdown: CashDayBreakdown;
  closure: CashClosure | null;
  expenses: CashExpense[];
  /** Populated by `listDay` (admin overview); left empty by `getOwnDay`. */
  loans: CashDayLoan[];
}

export interface CashCollectorOption {
  id: string;
  fullName: string;
}

export interface RegisterCashOpeningInput {
  collectorId: string;
  businessDate: string;
  amount: number;
  notes: string;
}

export interface UpdateCashOpeningInput {
  collectorId: string;
  businessDate: string;
  amount: number;
  reason: string;
}

/**
 * Voids the opening float of a collector's cash day. The movement is kept with type
 * `opening_float_voided` and the reason stays in Auditoría.
 */
export interface VoidCashOpeningInput {
  collectorId: string;
  businessDate: string;
  reason: string;
}

export interface RequestCashExpenseInput {
  /** Omit when the authenticated collector requests their own expense. */
  collectorId?: string;
  businessDate: string;
  category: CashExpenseCategory;
  amount: number;
  description: string;
  operationId?: string;
}

/** Back office registers an expense that is approved at once (viáticos included). */
export interface RegisterCashExpenseInput {
  collectorId: string;
  businessDate: string;
  category: CashExpenseCategory;
  amount: number;
  description: string;
  operationId?: string;
}

export interface ReviewCashExpenseInput {
  expenseId: string;
  approve: boolean;
  reason: string;
}

export interface SubmitCashClosureInput {
  businessDate: string;
  deliveredAmount: number;
  observation: string;
}

export interface ValidateCashClosureInput {
  closureId: string;
  observation: string;
}
