import { inject, Service } from '@angular/core';
import { SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '../errors/app-error';
import {
  CashClosure,
  CashCollectorOption,
  CashDayBreakdown,
  CashDayLoan,
  CashExpenseChange,
  CashExpenseRealtimeStatus,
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
import { emptyCashDayBreakdown } from '../calculations/cash-closure-calculations';
import { CashClosureRepository } from '../repositories/cash-closure.repository';
import { Database } from '../supabase/database.types';
import { SUPABASE } from '../supabase/supabase-client';

type BreakdownRow = Database['public']['Views']['collector_cash_day_breakdown']['Row'];
type DayLoanRow = Database['public']['Views']['collector_cash_day_loans']['Row'];
type ClosureRow = Database['public']['Tables']['cash_closures']['Row'];
type ExpenseRow = Database['public']['Tables']['cash_expenses']['Row'];

@Service({ autoProvided: false })
export class SupabaseCashClosureRepository implements CashClosureRepository {
  private readonly supabase = inject(SUPABASE) as SupabaseClient<Database>;

  async listActiveCollectors(): Promise<CashCollectorOption[]> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('id, full_name')
      .eq('role', 'collector')
      .eq('active', true)
      .order('full_name', { ascending: true });

    if (error) {
      throw this.toAppError(error, 'No se pudo cargar la lista de cobradores activos.');
    }

    return (data ?? []).map((row) => ({ id: row.id, fullName: row.full_name }));
  }

  async getOwnDay(businessDate: string): Promise<CollectorCashDay> {
    const { data: userData, error: userError } = await this.supabase.auth.getUser();

    if (userError || !userData.user) {
      throw new AppError(
        'AUTH_SESSION_EXPIRED',
        'La sesión expiró. Volvé a iniciar sesión.',
        userError,
      );
    }

    const collectorId = userData.user.id;
    const days = await this.fetchDays(businessDate, collectorId);
    return days[0] ?? this.emptyDay(collectorId, '', businessDate);
  }

  async listDay(businessDate: string): Promise<CollectorCashDay[]> {
    const collectors = await this.listActiveCollectors();
    const [days, loansByCollector] = await Promise.all([
      this.fetchDays(businessDate),
      this.fetchDayLoans(businessDate),
    ]);
    const byCollector = new Map(days.map((day) => [day.collectorId, day]));

    return collectors.map((collector) => {
      const day =
        byCollector.get(collector.id) ??
        this.emptyDay(collector.id, collector.fullName, businessDate);
      return {
        ...day,
        collectorName: collector.fullName,
        loans: loansByCollector.get(collector.id) ?? [],
      };
    });
  }

  async countPendingExpenses(): Promise<number> {
    const { count, error } = await this.supabase
      .from('cash_expenses')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending');

    if (error) {
      throw this.toAppError(error, 'No se pudieron cargar los gastos pendientes.');
    }

    return count ?? 0;
  }

  subscribeToExpenseChanges(
    userId: string,
    onChange: (change: CashExpenseChange) => void,
    onStatus?: (status: CashExpenseRealtimeStatus) => void,
  ): () => void {
    const channel = this.supabase.channel(`cash-expenses:${userId}`);

    channel
      .on<ExpenseRow>(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'cash_expenses' },
        (payload) => {
          if (payload.eventType === 'DELETE') return;
          onChange({
            eventType: payload.eventType,
            businessDate: payload.new.business_date,
            status: payload.new.status,
          });
        },
      )
      .subscribe((status) => onStatus?.(status));

    return () => {
      void this.supabase.removeChannel(channel);
    };
  }

  async registerOpening(input: RegisterCashOpeningInput): Promise<void> {
    const { error } = await this.supabase.rpc('register_cash_opening', {
      p_collector_id: input.collectorId,
      p_business_date: input.businessDate,
      p_amount: input.amount,
      p_notes: input.notes.trim() || undefined,
    });

    if (error) {
      throw this.openingError(error);
    }
  }

  async updateOpening(input: UpdateCashOpeningInput): Promise<void> {
    const { error } = await this.supabase.rpc('update_cash_opening', {
      p_collector_id: input.collectorId,
      p_business_date: input.businessDate,
      p_amount: input.amount,
      p_reason: input.reason.trim(),
    });

    if (error) {
      throw this.openingEditError(error);
    }
  }

  async voidOpening(input: VoidCashOpeningInput): Promise<void> {
    const { error } = await this.supabase.rpc('void_cash_opening', {
      p_collector_id: input.collectorId,
      p_business_date: input.businessDate,
      p_reason: input.reason.trim(),
    });

    if (error) {
      throw this.voidOpeningError(error);
    }
  }

  async requestExpense(input: RequestCashExpenseInput): Promise<CashExpense> {
    const { data, error } = await this.supabase.rpc('request_cash_expense', {
      p_business_date: input.businessDate,
      p_category: input.category,
      p_amount: input.amount,
      p_description: input.description.trim() || undefined,
      p_collector_id: input.collectorId,
      ...(input.operationId ? { p_operation_id: input.operationId } : {}),
    });

    if (error) {
      throw this.expenseError(error);
    }

    const row = data?.[0];
    if (!row) {
      throw new AppError('SUPABASE_RPC', 'La solicitud no devolvió el gasto registrado.');
    }

    return {
      id: row.expense_id,
      collectorId: row.collector_id,
      businessDate: row.business_date,
      category: row.category,
      amount: Number(row.amount),
      description: input.description.trim() || null,
      status: row.status,
      cashMovementId: null,
      requestedBy: '',
      reviewedBy: null,
      reviewedAt: null,
      rejectionReason: null,
      createdAt: new Date().toISOString(),
    };
  }

  async registerExpense(input: RegisterCashExpenseInput): Promise<void> {
    const { error } = await this.supabase.rpc('register_cash_expense', {
      p_collector_id: input.collectorId,
      p_business_date: input.businessDate,
      p_category: input.category,
      p_amount: input.amount,
      p_description: input.description.trim() || undefined,
      ...(input.operationId ? { p_operation_id: input.operationId } : {}),
    });

    if (error) {
      throw this.registerExpenseError(error);
    }
  }

  async reviewExpense(input: ReviewCashExpenseInput): Promise<void> {
    const { error } = await this.supabase.rpc('review_cash_expense', {
      p_expense_id: input.expenseId,
      p_approve: input.approve,
      p_reason: input.reason.trim() || undefined,
    });

    if (error) {
      throw this.reviewError(error);
    }
  }

  async submitClosure(input: SubmitCashClosureInput): Promise<CashClosure> {
    const { data: userData, error: userError } = await this.supabase.auth.getUser();

    if (userError || !userData.user) {
      throw new AppError(
        'AUTH_SESSION_EXPIRED',
        'La sesión expiró. Volvé a iniciar sesión.',
        userError,
      );
    }

    const { data, error } = await this.supabase.rpc('submit_cash_closure', {
      p_business_date: input.businessDate,
      p_delivered_amount: input.deliveredAmount,
      p_observation: input.observation.trim() || undefined,
    });

    if (error) {
      throw this.submitError(error);
    }

    const row = data?.[0];
    if (!row) {
      throw new AppError('SUPABASE_RPC', 'El cierre no devolvió la confirmación esperada.');
    }

    return {
      id: row.closure_id,
      collectorId: userData.user.id,
      businessDate: input.businessDate,
      expectedAmount: Number(row.expected_amount),
      deliveredAmount: Number(row.delivered_amount),
      differenceAmount: Number(row.difference_amount),
      status: row.closure_status,
      observation: input.observation.trim() || null,
      submittedAt: new Date().toISOString(),
      validatedAt: null,
      validatedBy: null,
    };
  }

  async validateClosure(input: ValidateCashClosureInput): Promise<void> {
    const { error } = await this.supabase.rpc('validate_cash_closure', {
      p_closure_id: input.closureId,
      p_observation: input.observation.trim() || undefined,
    });

    if (error) {
      throw this.validateError(error);
    }
  }

  // ==========================================================
  // PRIVATE HELPERS
  // ==========================================================

  private async fetchDays(businessDate: string, collectorId?: string): Promise<CollectorCashDay[]> {
    let breakdownQuery = this.supabase
      .from('collector_cash_day_breakdown')
      .select('*')
      .eq('business_date', businessDate);
    let closuresQuery = this.supabase
      .from('cash_closures')
      .select('*')
      .eq('business_date', businessDate);
    let expensesQuery = this.supabase
      .from('cash_expenses')
      .select('*')
      .eq('business_date', businessDate)
      .order('created_at', { ascending: false });

    if (collectorId) {
      breakdownQuery = breakdownQuery.eq('collector_id', collectorId);
      closuresQuery = closuresQuery.eq('collector_id', collectorId);
      expensesQuery = expensesQuery.eq('collector_id', collectorId);
    }

    const [breakdownResult, closuresResult, expensesResult] = await Promise.all([
      breakdownQuery,
      closuresQuery,
      expensesQuery,
    ]);

    if (breakdownResult.error) {
      throw this.toAppError(breakdownResult.error, 'No se pudo cargar el resumen de caja.');
    }
    if (closuresResult.error) {
      throw this.toAppError(closuresResult.error, 'No se pudo cargar el cierre de caja.');
    }
    if (expensesResult.error) {
      throw this.toAppError(expensesResult.error, 'No se pudo cargar los gastos operativos.');
    }

    const closureByCollector = new Map(
      (closuresResult.data ?? []).map((row) => [row.collector_id, this.toClosure(row)]),
    );
    const expensesByCollector = new Map<string, CashExpense[]>();
    for (const row of expensesResult.data ?? []) {
      const list = expensesByCollector.get(row.collector_id) ?? [];
      list.push(this.toExpense(row));
      expensesByCollector.set(row.collector_id, list);
    }

    const breakdownByCollector = new Map<string, CashDayBreakdown>();
    for (const row of breakdownResult.data ?? []) {
      if (row.collector_id === null || row.business_date === null) continue;
      breakdownByCollector.set(row.collector_id, this.toBreakdown(row));
    }

    const collectorIds = new Set([
      ...breakdownByCollector.keys(),
      ...closureByCollector.keys(),
      ...expensesByCollector.keys(),
    ]);

    return [...collectorIds].map((currentCollectorId) => ({
      collectorId: currentCollectorId,
      collectorName: '',
      businessDate,
      breakdown:
        breakdownByCollector.get(currentCollectorId) ??
        emptyCashDayBreakdown(currentCollectorId, businessDate),
      closure: closureByCollector.get(currentCollectorId) ?? null,
      expenses: expensesByCollector.get(currentCollectorId) ?? [],
      loans: [],
    }));
  }

  private async fetchDayLoans(businessDate: string): Promise<Map<string, CashDayLoan[]>> {
    const { data, error } = await this.supabase
      .from('collector_cash_day_loans')
      .select('*')
      .eq('business_date', businessDate)
      .order('occurred_at', { ascending: true });

    if (error) {
      throw this.toAppError(error, 'No se pudieron cargar los préstamos del día.');
    }

    const loansByCollector = new Map<string, CashDayLoan[]>();
    for (const row of data ?? []) {
      if (row.collector_id === null || row.movement_id === null) continue;
      const list = loansByCollector.get(row.collector_id) ?? [];
      list.push(this.toDayLoan(row));
      loansByCollector.set(row.collector_id, list);
    }
    return loansByCollector;
  }

  private emptyDay(
    collectorId: string,
    collectorName: string,
    businessDate: string,
  ): CollectorCashDay {
    return {
      collectorId,
      collectorName,
      businessDate,
      breakdown: emptyCashDayBreakdown(collectorId, businessDate),
      closure: null,
      expenses: [],
      loans: [],
    };
  }

  private toBreakdown(row: BreakdownRow): CashDayBreakdown {
    return {
      collectorId: row.collector_id ?? '',
      businessDate: row.business_date ?? '',
      openingAmount: Number(row.opening_amount ?? 0),
      allowanceAmount: Number(row.allowance_amount ?? 0),
      cashCollectedAmount: Number(row.cash_collected_amount ?? 0),
      yapeCollectedAmount: Number(row.yape_collected_amount ?? 0),
      plinCollectedAmount: Number(row.plin_collected_amount ?? 0),
      transferCollectedAmount: Number(row.transfer_collected_amount ?? 0),
      voidedCashAmount: Number(row.voided_cash_amount ?? 0),
      sameDayVoidedCashAmount: Number(row.same_day_voided_cash_amount ?? 0),
      sameDayVoidedDigitalAmount: Number(row.same_day_voided_digital_amount ?? 0),
      loanDisbursementAmount: Number(row.loan_disbursement_amount ?? 0),
      loanVoidAmount: Number(row.loan_void_amount ?? 0),
      sameDayLoanVoidAmount: Number(row.same_day_loan_void_amount ?? 0),
      operatingExpenseAmount: Number(row.operating_expense_amount ?? 0),
      renewedBalanceAmount: Number(row.renewed_balance_amount ?? 0),
    };
  }

  private toDayLoan(row: DayLoanRow): CashDayLoan {
    const cashAmount = Number(row.cash_amount ?? 0);

    return {
      movementId: row.movement_id ?? '',
      loanId: row.loan_id,
      customerId: row.customer_id,
      customerName: row.customer_name,
      isRenewal: row.is_renewal ?? false,
      // RLS may hide the loan: then only its cash is known.
      principalAmount: Number(row.principal_amount ?? cashAmount),
      cashAmount,
      renewedBalanceAmount: Number(row.renewed_balance_amount ?? 0),
      voidedSameDay: row.voided_same_day ?? false,
      loanStatus: row.loan_status,
      occurredAt: row.occurred_at ?? '',
    };
  }

  private toClosure(row: ClosureRow): CashClosure {
    return {
      id: row.id,
      collectorId: row.collector_id,
      businessDate: row.business_date,
      expectedAmount: Number(row.expected_amount),
      deliveredAmount: Number(row.delivered_amount),
      differenceAmount: Number(row.difference_amount ?? 0),
      status: row.status,
      observation: row.observation,
      submittedAt: row.submitted_at,
      validatedAt: row.validated_at,
      validatedBy: row.validated_by,
    };
  }

  private toExpense(row: ExpenseRow): CashExpense {
    return {
      id: row.id,
      collectorId: row.collector_id,
      businessDate: row.business_date,
      category: row.category,
      amount: Number(row.amount),
      description: row.description,
      status: row.status,
      cashMovementId: row.cash_movement_id,
      requestedBy: row.requested_by,
      reviewedBy: row.reviewed_by,
      reviewedAt: row.reviewed_at,
      rejectionReason: row.rejection_reason,
      createdAt: row.created_at,
    };
  }

  // ==========================================================
  // ERRORS
  // ==========================================================

  private openingError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (message.includes('Only administrators or supervisors may register an opening float')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un administrador o supervisor puede registrar la apertura.',
        error,
      );
    }
    if (message.includes('Opening float has already been registered')) {
      return new AppError(
        'VALIDATION',
        'Ya se registró la apertura de este cobrador para esta fecha.',
        error,
      );
    }
    if (message.includes('Opening float must be registered for an active collector')) {
      return new AppError('VALIDATION', 'Seleccioná un cobrador activo válido.', error);
    }
    if (message.includes('Opening float amount must be greater than zero')) {
      return new AppError('VALIDATION', 'El monto de apertura debe ser mayor que cero.', error);
    }
    if (message.includes('Future opening floats are not allowed')) {
      return new AppError(
        'VALIDATION',
        'No se puede registrar una apertura con fecha futura.',
        error,
      );
    }
    if (
      message.includes('Cannot register cash movements once the cash closure has been validated')
    ) {
      return new AppError(
        'VALIDATION',
        'No se puede modificar la caja: el cierre de ese día ya fue validado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo registrar la apertura.');
  }

  private openingEditError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (message.includes('Only administrators or supervisors may edit an opening float')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un administrador o supervisor puede editar la apertura.',
        error,
      );
    }
    if (message.includes('Opening float cannot be edited after cash closure submission')) {
      return new AppError(
        'VALIDATION',
        'La apertura solo puede editarse antes de enviar el cierre del cobrador.',
        error,
      );
    }
    if (message.includes('Required access permission is missing')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'No tenés permiso para editar aperturas de caja.',
        error,
      );
    }
    if (message.includes('Opening float was not found for this collector and date')) {
      return new AppError(
        'VALIDATION',
        'No se encontró una apertura registrada para este cobrador y fecha.',
        error,
      );
    }
    if (message.includes('Opening correction reason must contain')) {
      return new AppError(
        'VALIDATION',
        'Ingresá un motivo de corrección de entre 5 y 300 caracteres.',
        error,
      );
    }
    if (message.includes('Opening float amount must be greater than zero')) {
      return new AppError('VALIDATION', 'El monto de apertura debe ser mayor que cero.', error);
    }
    if (message.includes('Opening float amount may contain at most two decimals')) {
      return new AppError('VALIDATION', 'El monto admite como máximo dos decimales.', error);
    }
    if (message.includes('Future opening floats are not allowed')) {
      return new AppError('VALIDATION', 'No se puede editar una apertura con fecha futura.', error);
    }

    return this.toAppError(error, 'No se pudo actualizar la apertura.');
  }

  private voidOpeningError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (
      message.includes('Required access permission is missing') ||
      message.includes('Only administrators or supervisors may void an opening float')
    ) {
      return new AppError('AUTH_UNAUTHORIZED', 'No tienes permiso para anular aperturas.', error);
    }
    if (message.includes('Void reason must contain between 5 and 1000 characters')) {
      return new AppError(
        'VALIDATION',
        'Escribe el motivo de la anulación (entre 5 y 1000 caracteres).',
        error,
      );
    }
    if (
      message.includes('Cannot void an opening once the cash closure has been validated') ||
      message.includes('Cannot register cash movements once the cash closure has been validated')
    ) {
      return new AppError(
        'VALIDATION',
        'No se puede anular la apertura: el cierre de ese día ya fue validado.',
        error,
      );
    }
    if (message.includes('No opening float registered for this collector and date')) {
      return new AppError(
        'VALIDATION',
        'Ese día no tiene apertura registrada. Actualiza la pantalla: puede que ya se haya anulado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo anular la apertura.');
  }

  private expenseError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (message.includes('Collector cannot request an expense for another portfolio')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'No podés registrar un gasto para otro cobrador.',
        error,
      );
    }
    if (message.includes('Collector is required when an administrator requests an expense')) {
      return new AppError('VALIDATION', 'Seleccioná el cobrador para este gasto.', error);
    }
    if (message.includes('Expense must be requested for an active collector')) {
      return new AppError('VALIDATION', 'Seleccioná un cobrador activo válido.', error);
    }
    if (message.includes('Expense amount must be greater than zero')) {
      return new AppError('VALIDATION', 'El monto del gasto debe ser mayor que cero.', error);
    }
    if (message.includes('Future expenses are not allowed')) {
      return new AppError('VALIDATION', 'No se puede registrar un gasto con fecha futura.', error);
    }
    if (message.includes('Operation id was already used for a different expense')) {
      return new AppError(
        'VALIDATION',
        'Este intento ya registró otro gasto. Cerrá el formulario y volvé a abrirlo.',
        error,
      );
    }
    if (message.includes('Cannot request an expense once the cash closure has been validated')) {
      return new AppError(
        'VALIDATION',
        'No se puede registrar un gasto: el cierre de ese día ya fue validado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo registrar el gasto.');
  }

  private registerExpenseError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (message.includes('Required access permission is missing')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Tu rol no tiene permiso para registrar gastos operativos.',
        error,
      );
    }
    if (message.includes('Only administrators or supervisors may register expenses')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un administrador o supervisor puede registrar gastos.',
        error,
      );
    }
    if (message.includes('Expense must be registered for an active collector')) {
      return new AppError('VALIDATION', 'Selecciona un cobrador activo válido.', error);
    }
    if (message.includes('Expense category is required')) {
      return new AppError('VALIDATION', 'Selecciona la categoría del gasto.', error);
    }
    if (message.includes('Expense amount must be greater than zero')) {
      return new AppError('VALIDATION', 'El monto del gasto debe ser mayor que cero.', error);
    }
    if (message.includes('Expense amount may contain at most two decimals')) {
      return new AppError(
        'VALIDATION',
        'El monto del gasto admite como máximo dos decimales.',
        error,
      );
    }
    if (message.includes('Future expenses are not allowed')) {
      return new AppError('VALIDATION', 'No se puede registrar un gasto con fecha futura.', error);
    }
    if (message.includes('Operation id was already used for a different expense')) {
      return new AppError(
        'VALIDATION',
        'Este intento ya registró otro gasto. Cierra el formulario y vuelve a abrirlo.',
        error,
      );
    }
    if (
      message.includes('Cannot register an expense once the cash closure has been validated') ||
      message.includes('Cannot register cash movements once the cash closure has been validated')
    ) {
      return new AppError(
        'VALIDATION',
        'No se puede registrar el gasto: el cierre de ese día ya fue validado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo registrar el gasto.');
  }

  private reviewError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (message.includes('Only administrators or supervisors may review expenses')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un administrador o supervisor puede revisar gastos.',
        error,
      );
    }
    if (message.includes('A rejection reason is required')) {
      return new AppError('VALIDATION', 'Ingresá el motivo del rechazo.', error);
    }
    if (message.includes('Only pending expenses may be reviewed')) {
      return new AppError('VALIDATION', 'Este gasto ya fue revisado.', error);
    }
    if (message.includes('Expense not found')) {
      return new AppError('VALIDATION', 'No se encontró el gasto.', error);
    }
    if (message.includes('Cannot review an expense once the cash closure has been validated')) {
      return new AppError(
        'VALIDATION',
        'No se puede revisar el gasto: el cierre de ese día ya fue validado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo revisar el gasto.');
  }

  private submitError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (this.isNegativeExpectedCash(message, error)) {
      return new AppError(
        'VALIDATION',
        'El efectivo esperado del día quedó en negativo: los préstamos y gastos superan la apertura y lo cobrado. Pide a tu supervisor que revise la apertura y los gastos del día.',
        error,
      );
    }

    if (message.includes('Only collectors may submit their cash closure')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un cobrador puede enviar su propio cierre de caja.',
        error,
      );
    }
    if (message.includes('Future cash closures are not allowed')) {
      return new AppError('VALIDATION', 'No se puede cerrar caja con fecha futura.', error);
    }
    if (message.includes('Delivered amount cannot be negative')) {
      return new AppError('VALIDATION', 'El monto entregado no puede ser negativo.', error);
    }
    if (
      message.includes(
        'An observation is required when the delivered amount differs from the expected amount',
      )
    ) {
      return new AppError(
        'VALIDATION',
        'Ingresá una observación: el monto entregado no coincide con el esperado.',
        error,
      );
    }
    if (message.includes('Validated cash closure cannot be resubmitted')) {
      return new AppError(
        'VALIDATION',
        'Este cierre ya fue validado y no se puede modificar.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo enviar el cierre de caja.');
  }

  private validateError(error: unknown): AppError {
    const message = this.errorMessage(error);

    const operationalError = this.operationalProfileError(message, error);
    if (operationalError) return operationalError;

    if (this.isNegativeExpectedCash(message, error)) {
      return new AppError(
        'VALIDATION',
        'El efectivo esperado del día quedó en negativo: los préstamos y gastos superan la apertura y lo cobrado. Revisa que la apertura y los gastos del día estén bien registrados.',
        error,
      );
    }

    if (message.includes('Only administrators or supervisors may validate cash closures')) {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'Solo un administrador o supervisor puede validar el cierre.',
        error,
      );
    }
    if (message.includes('Cash closure not found')) {
      return new AppError('VALIDATION', 'No se encontró el cierre de caja.', error);
    }
    if (message.includes('Only submitted cash closures may be validated')) {
      return new AppError(
        'VALIDATION',
        'Solo se pueden validar cierres enviados por el cobrador.',
        error,
      );
    }
    if (
      message.includes(
        'An observation is required when the delivered amount differs from the expected amount',
      )
    ) {
      return new AppError(
        'VALIDATION',
        'Ingresá una observación: el monto entregado no coincide con el esperado.',
        error,
      );
    }

    return this.toAppError(error, 'No se pudo validar el cierre de caja.');
  }

  /**
   * `private.current_app_role()` returns NULL (not an error) whenever the profile is inactive,
   * still has a pending PIN change, or the session predates the latest credential reset — every
   * cash-closure RPC now raises this exact message in that case (see
   * `supabase/migrations/20261025140000_cash_closure_operational_profile_guard.sql`) instead of
   * silently bypassing the check or falling back to the generic "sin permisos" message.
   */
  private operationalProfileError(message: string, error: unknown): AppError | null {
    if (!message.includes('Active application profile required')) return null;

    return new AppError(
      'AUTH_UNAUTHORIZED',
      'Tu cuenta no está habilitada para operar todavía: completá el cambio de tu PIN o volvé a iniciar sesión. Si el problema sigue, contactá a un administrador.',
      error,
    );
  }

  /**
   * `cash_closures.expected_amount` must not be negative
   * (`cash_closures_expected_non_negative_chk`), and submit/validate store the day's expected cash
   * as is. It goes negative when loans and expenses exceed the opening float plus the cash
   * collected, which usually means the opening or a collection is missing.
   */
  private isNegativeExpectedCash(message: string, error: unknown): boolean {
    return (
      this.errorCode(error) === '23514' &&
      message.includes('cash_closures_expected_non_negative_chk')
    );
  }

  private toAppError(error: unknown, fallbackMessage: string): AppError {
    const code = this.errorCode(error);

    if (code === '42501') {
      return new AppError(
        'AUTH_UNAUTHORIZED',
        'No tenés permisos para realizar esta acción.',
        error,
      );
    }

    if (code === '22023' || code === '23505') {
      return new AppError('VALIDATION', this.errorMessage(error) || fallbackMessage, error);
    }

    return new AppError('SUPABASE_RPC', fallbackMessage, error);
  }

  private errorCode(error: unknown): string {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
    ) {
      return error.code;
    }
    return '';
  }

  private errorMessage(error: unknown): string {
    if (
      typeof error === 'object' &&
      error !== null &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      return error.message;
    }
    return '';
  }
}
