import { InjectionToken } from '@angular/core';
import {
  CashClosure,
  CashExpenseChange,
  CashExpenseRealtimeStatus,
  CashCollectorOption,
  CashExpense,
  CollectorCashDay,
  RegisterCashExpenseInput,
  RegisterCashOpeningInput,
  RequestCashExpenseInput,
  ReviewCashExpenseInput,
  SubmitCashClosureInput,
  UpdateCashOpeningInput,
  ValidateCashClosureInput,
  VoidCashOpeningInput,
} from '../models/cash-closure.model';

export interface CashClosureRepository {
  listActiveCollectors(): Promise<CashCollectorOption[]>;

  /** The authenticated collector's own day (collector-side screen). */
  getOwnDay(businessDate: string): Promise<CollectorCashDay>;

  /** Every collector's day for the given date (admin/supervisor overview). */
  listDay(businessDate: string): Promise<CollectorCashDay[]>;

  countPendingExpenses(): Promise<number>;
  subscribeToExpenseChanges(
    userId: string,
    onChange: (change: CashExpenseChange) => void,
    onStatus?: (status: CashExpenseRealtimeStatus) => void,
  ): () => void;

  registerOpening(input: RegisterCashOpeningInput): Promise<void>;
  /** Back office only: the opening stops counting in the expected cash and can be registered again. */
  voidOpening(input: VoidCashOpeningInput): Promise<void>;
  updateOpening(input: UpdateCashOpeningInput): Promise<void>;

  requestExpense(input: RequestCashExpenseInput): Promise<CashExpense>;
  /** Back office only: the expense is approved at once and lowers the expected cash. */
  registerExpense(input: RegisterCashExpenseInput): Promise<void>;
  reviewExpense(input: ReviewCashExpenseInput): Promise<void>;

  submitClosure(input: SubmitCashClosureInput): Promise<CashClosure>;
  validateClosure(input: ValidateCashClosureInput): Promise<void>;
}

export const CASH_CLOSURE_REPOSITORY = new InjectionToken<CashClosureRepository>(
  'CASH_CLOSURE_REPOSITORY',
);
