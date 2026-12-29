import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import {
  form,
  FormField,
  max,
  maxLength,
  minLength,
  min,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import { FormsModule } from '@angular/forms';
import { MessageService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { DatePickerModule } from 'primeng/datepicker';
import { DialogModule } from 'primeng/dialog';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { MessageModule } from 'primeng/message';
import { SelectModule } from 'primeng/select';
import { SkeletonModule } from 'primeng/skeleton';
import { TagModule } from 'primeng/tag';
import {
  calculateClosureDifference,
  calculateExpectedCash,
  summarizeCashDay,
  summarizeDayLoans,
} from '../../../core/calculations/cash-closure-calculations';
import { isSundayDate, parseDateValue, toIsoDateLima } from '../../../core/calculations/date-time';
import { roundMoney } from '../../../core/calculations/money';
import { newOperationId } from '../../../core/calculations/operation-id';
import {
  CashExpense,
  CashExpenseCategory,
  CollectorCashDay,
} from '../../../core/models/cash-closure.model';
import {
  OPENING_VOID_REASON_OPTIONS,
  resolveVoidReason,
  VoidReasonCode,
} from '../../../core/models/void-reason.model';
import { EsDate } from '../../../shared/pipes/es-date';
import { formatPen, PenCurrency } from '../../../shared/pipes/pen-currency';
import { CashClosureStore } from './cash-closure.store';
import { AccessControlService } from '../../../core/services/access-control.service';

interface OpeningFormModel {
  amount: number;
  notes: string;
}

interface VoidOpeningFormModel {
  reasonCode: VoidReasonCode | '';
  customReason: string;
}

interface ExpenseFormModel {
  category: CashExpenseCategory;
  amount: number;
  description: string;
}

interface OpeningEditFormModel {
  amount: number;
  reason: string;
}

interface RejectFormModel {
  reason: string;
}

interface ValidateFormModel {
  observation: string;
}

const emptyOpeningModel = (): OpeningFormModel => ({ amount: 0, notes: '' });
const emptyVoidOpeningModel = (): VoidOpeningFormModel => ({ reasonCode: '', customReason: '' });
const emptyExpenseModel = (): ExpenseFormModel => ({
  category: 'other',
  amount: 0,
  description: '',
});
const emptyOpeningEditModel = (amount = 0): OpeningEditFormModel => ({ amount, reason: '' });
const emptyRejectModel = (): RejectFormModel => ({ reason: '' });
const emptyValidateModel = (): ValidateFormModel => ({ observation: '' });

const CATEGORY_OPTIONS: Array<{ label: string; value: CashExpenseCategory }> = [
  { label: 'Combustible', value: 'fuel' },
  { label: 'Peajes', value: 'tolls' },
  { label: 'Pasajes', value: 'fares' },
  { label: 'Estacionamiento', value: 'parking' },
  { label: 'Alimentación', value: 'meals' },
  { label: 'Otros', value: 'other' },
];

@Component({
  selector: 'app-admin-cash-closure',
  imports: [
    ButtonModule,
    DatePickerModule,
    DialogModule,
    EsDate,
    FormField,
    FormsModule,
    InputNumberModule,
    InputTextModule,
    MessageModule,
    PenCurrency,
    SelectModule,
    SkeletonModule,
    TagModule,
  ],
  templateUrl: './cash-closure.html',
})
export default class AdminCashClosure {
  protected readonly store = inject(CashClosureStore);
  protected readonly access = inject(AccessControlService);
  private readonly messageService = inject(MessageService);

  protected readonly loadingRows = [1, 2, 3];
  protected readonly categoryOptions = CATEGORY_OPTIONS;
  protected readonly selectedDate = linkedSignal(() => parseDateValue(this.store.businessDate()));

  // Opening dialog.
  protected readonly openingDialogVisible = signal(false);
  protected readonly isEditingOpening = signal(false);
  protected readonly openingModel = signal<OpeningFormModel>(emptyOpeningModel());
  protected readonly openingForm = form(this.openingModel, (path) => {
    min(path.amount, 0.01, { message: 'El monto debe ser mayor que cero.' });
    maxLength(path.notes, 300, { message: 'La nota no puede superar 300 caracteres.' });
  });
  protected readonly openingEditModel = signal<OpeningEditFormModel>(emptyOpeningEditModel());
  protected readonly openingEditForm = form(this.openingEditModel, (path) => {
    min(path.amount, 0.01, { message: 'El monto debe ser mayor que cero.' });
    required(path.reason, { message: 'Ingresá el motivo de la corrección.' });
    minLength(path.reason, 5, { message: 'El motivo debe tener al menos 5 caracteres.' });
    maxLength(path.reason, 300, { message: 'El motivo no puede superar 300 caracteres.' });
  });

  // Void-opening dialog: the opening stops counting in the expected cash but stays audited.
  protected readonly openingVoidReasonOptions = OPENING_VOID_REASON_OPTIONS;
  protected readonly voidOpeningDialogVisible = signal(false);
  protected readonly voidOpeningModel = signal<VoidOpeningFormModel>(emptyVoidOpeningModel());
  protected readonly voidOpeningForm = form(this.voidOpeningModel, (path) => {
    required(path.reasonCode, { message: 'Selecciona un motivo.' });
    maxLength(path.customReason, 1000, { message: 'El motivo no puede superar 1000 caracteres.' });
    validate(path.customReason, ({ valueOf }) =>
      valueOf(path.reasonCode) === 'other' && valueOf(path.customReason).trim().length < 5
        ? { kind: 'required', message: 'Explica el motivo en al menos 5 caracteres.' }
        : undefined,
    );
  });

  // Reject-expense dialog (approve happens directly from the list).
  protected readonly rejectDialogVisible = signal(false);
  protected readonly rejectingExpense = signal<CashExpense | null>(null);
  protected readonly rejectModel = signal<RejectFormModel>(emptyRejectModel());
  protected readonly rejectForm = form(this.rejectModel, (path) => {
    required(path.reason, { message: 'Ingresá el motivo del rechazo.' });
    maxLength(path.reason, 300, { message: 'El motivo no puede superar 300 caracteres.' });
  });

  // Register-expense dialog: back office registers an expense that is approved at once.
  private expenseOperationId = newOperationId();
  protected readonly expenseDialogVisible = signal(false);
  protected readonly expenseModel = signal<ExpenseFormModel>(emptyExpenseModel());
  protected readonly expenseForm = form(this.expenseModel, (path) => {
    required(path.category, { message: 'Selecciona la categoría.' });
    min(path.amount, 0.01, { message: 'El monto debe ser mayor que cero.' });
    maxLength(path.description, 300, {
      message: 'La descripción no puede superar 300 caracteres.',
    });
  });

  // Validate-closure dialog.
  protected readonly validateDialogVisible = signal(false);
  protected readonly validateModel = signal<ValidateFormModel>(emptyValidateModel());
  protected readonly validateForm = form(this.validateModel, (path) => {
    maxLength(path.observation, 300, {
      message: 'La observación no puede superar 300 caracteres.',
    });
    validate(path.observation, ({ valueOf }) => {
      const day = this.store.selectedDay();
      const closure = day?.closure;
      if (!closure) return undefined;
      const hasDifference = closure.deliveredAmount !== calculateExpectedCash(day.breakdown);
      const hasObservation = !!closure.observation?.trim() || !!valueOf(path.observation).trim();
      return hasDifference && !hasObservation
        ? {
            kind: 'required',
            message: 'Ingresá una observación: el monto entregado no coincide con el esperado.',
          }
        : undefined;
    });
  });

  protected readonly daySummary = computed(() => {
    const day = this.store.selectedDay();
    return day ? summarizeCashDay(day.breakdown) : null;
  });
  protected readonly adjustmentAmount = computed(() =>
    Math.abs(this.daySummary()?.validatedDayAdjustment ?? 0),
  );
  protected readonly dayLoansTotals = computed(() => {
    const day = this.store.selectedDay();
    return day ? summarizeDayLoans(day.loans) : null;
  });
  protected readonly closureDifference = computed(() => {
    const closure = this.store.selectedDay()?.closure;
    return closure ? calculateClosureDifference(closure, this.store.selectedExpectedCash()) : 0;
  });
  protected readonly isSundayBusinessDate = computed(() => isSundayDate(this.store.businessDate()));
  // A second opening or any change to a validated day is rejected by the database anyway.
  protected readonly canRegisterOpening = computed(() => {
    const day = this.store.selectedDay();
    return (
      !!day &&
      day.breakdown.openingAmount === 0 &&
      day.closure?.status !== 'validated' &&
      this.access.can('cash_closure.submit')
    );
  });
  protected readonly canVoidOpening = computed(() => {
    const day = this.store.selectedDay();
    return (
      !!day &&
      day.breakdown.openingAmount > 0 &&
      day.closure?.status !== 'validated' &&
      this.access.can('cash_closure.validate')
    );
  });
  protected readonly voidOpeningPreview = computed(() => {
    const day = this.store.selectedDay();
    if (!day) return null;
    const expectedAfter = roundMoney(
      this.store.selectedExpectedCash() - day.breakdown.openingAmount,
    );
    return {
      expectedBefore: this.store.selectedExpectedCash(),
      expectedAfter,
      differenceAfter:
        day.closure?.status === 'submitted'
          ? calculateClosureDifference(day.closure, expectedAfter)
          : null,
    };
  });

  constructor() {
    void this.store.load();
  }

  protected async changeDate(value: Date | null): Promise<void> {
    if (!value) return;
    this.store.setBusinessDate(toIsoDateLima(value));
  }

  protected selectCollector(day: CollectorCashDay): void {
    this.store.selectCollector(day.collectorId);
  }

  protected calculateExpectedCashFor(day: CollectorCashDay): number {
    return calculateExpectedCash(day.breakdown);
  }

  protected pendingCountFor(day: CollectorCashDay): number {
    return day.expenses.filter((expense) => expense.status === 'pending').length;
  }

  protected canManageOpening(day: CollectorCashDay): boolean {
    if (day.closure?.status === 'validated') return false;
    if (day.breakdown.openingAmount <= 0) return true;
    return day.closure === null || day.closure.status === 'draft';
  }

  // ----------------------------------------------------------------
  // Opening
  // ----------------------------------------------------------------

  protected openOpeningDialog(): void {
    const day = this.store.selectedDay();
    if (!day) return;

    this.store.clearError();
    const editing = day.breakdown.openingAmount > 0;
    this.isEditingOpening.set(editing);
    if (editing) {
      this.openingEditModel.set(emptyOpeningEditModel(day.breakdown.openingAmount));
      this.openingEditForm().reset();
    } else {
      this.openingModel.set(emptyOpeningModel());
      this.openingForm().reset();
    }
    this.openingDialogVisible.set(true);
  }

  protected submitOpening(): void {
    const day = this.store.selectedDay();
    if (!day) return;

    if (this.isEditingOpening()) {
      void submit(this.openingEditForm, async () => {
        const model = this.openingEditModel();
        const ok = await this.store.updateOpening({
          collectorId: day.collectorId,
          amount: model.amount,
          reason: model.reason.trim(),
        });

        if (ok) {
          this.openingDialogVisible.set(false);
          this.messageService.add({
            severity: 'success',
            summary: 'Apertura actualizada',
            detail: `Se actualizó para ${day.collectorName}.`,
          });
        }
      });
      return;
    }

    void submit(this.openingForm, async () => {
      const model = this.openingModel();
      const ok = await this.store.registerOpening({
        collectorId: day.collectorId,
        amount: model.amount,
        notes: model.notes.trim(),
      });

      if (ok) {
        this.openingDialogVisible.set(false);
        this.messageService.add({
          severity: 'success',
          summary: 'Apertura registrada',
          detail: `Se registró para ${day.collectorName}.`,
        });
      }
    });
  }

  protected openVoidOpeningDialog(): void {
    this.store.clearError();
    this.voidOpeningModel.set(emptyVoidOpeningModel());
    this.voidOpeningForm().reset();
    this.voidOpeningDialogVisible.set(true);
  }

  protected submitVoidOpening(): void {
    const day = this.store.selectedDay();
    if (!day) return;
    const amount = day.breakdown.openingAmount;

    void submit(this.voidOpeningForm, async () => {
      const model = this.voidOpeningModel();
      const reason = resolveVoidReason(model.reasonCode, model.customReason);
      if (!reason) return;

      const ok = await this.store.voidOpening({ collectorId: day.collectorId, reason });
      if (ok) {
        this.voidOpeningDialogVisible.set(false);
        this.messageService.add({
          severity: 'success',
          summary: 'Apertura anulada',
          detail: `La apertura de ${formatPen(amount)} de ${day.collectorName} ya no cuenta en el efectivo esperado.`,
        });
      }
    });
  }

  // ----------------------------------------------------------------
  // Register expense
  // ----------------------------------------------------------------

  protected openExpenseDialog(): void {
    this.store.clearError();
    this.expenseModel.set(emptyExpenseModel());
    this.expenseForm().reset();
    this.expenseOperationId = newOperationId();
    this.expenseDialogVisible.set(true);
  }

  protected submitExpense(): void {
    const day = this.store.selectedDay();
    if (!day) return;

    void submit(this.expenseForm, async () => {
      const model = this.expenseModel();
      const ok = await this.store.registerExpense({
        collectorId: day.collectorId,
        category: model.category,
        amount: model.amount,
        description: model.description.trim(),
        operationId: this.expenseOperationId,
      });

      if (ok) {
        this.expenseOperationId = newOperationId();
        this.expenseDialogVisible.set(false);
        this.messageService.add({
          severity: 'success',
          summary: 'Gasto registrado',
          detail: `Se descontó del efectivo esperado de ${day.collectorName}.`,
        });
      }
    });
  }

  // ----------------------------------------------------------------
  // Review expenses
  // ----------------------------------------------------------------

  protected async approveExpense(expense: CashExpense): Promise<void> {
    const ok = await this.store.reviewExpense({ expenseId: expense.id, approve: true, reason: '' });
    if (ok) {
      this.messageService.add({
        severity: 'success',
        summary: 'Gasto aprobado',
        detail: 'Se descontó del efectivo esperado.',
      });
    }
  }

  protected openRejectDialog(expense: CashExpense): void {
    this.store.clearError();
    this.rejectingExpense.set(expense);
    this.rejectModel.set(emptyRejectModel());
    this.rejectForm().reset();
    this.rejectDialogVisible.set(true);
  }

  protected submitReject(): void {
    const expense = this.rejectingExpense();
    if (!expense) return;

    void submit(this.rejectForm, async () => {
      const ok = await this.store.reviewExpense({
        expenseId: expense.id,
        approve: false,
        reason: this.rejectModel().reason.trim(),
      });

      if (ok) {
        this.rejectDialogVisible.set(false);
        this.messageService.add({
          severity: 'info',
          summary: 'Gasto rechazado',
          detail: 'No afecta el efectivo esperado.',
        });
      }
    });
  }

  // ----------------------------------------------------------------
  // Validate closure
  // ----------------------------------------------------------------

  protected openValidateDialog(): void {
    this.store.clearError();
    this.validateModel.set(emptyValidateModel());
    this.validateForm().reset();
    this.validateDialogVisible.set(true);
  }

  protected submitValidate(): void {
    const closure = this.store.selectedDay()?.closure;
    if (!closure) return;

    void submit(this.validateForm, async () => {
      const ok = await this.store.validateClosure(
        closure.id,
        this.validateModel().observation.trim(),
      );
      if (ok) {
        this.validateDialogVisible.set(false);
        this.messageService.add({
          severity: 'success',
          summary: 'Cierre validado',
          detail: 'La caja del día quedó conciliada.',
        });
      }
    });
  }

  // ----------------------------------------------------------------
  // Labels
  // ----------------------------------------------------------------

  protected categoryLabel(category: CashExpenseCategory): string {
    return CATEGORY_OPTIONS.find((option) => option.value === category)?.label ?? category;
  }

  protected expenseStatusLabel(status: CashExpense['status']): string {
    return { pending: 'Pendiente', approved: 'Aprobado', rejected: 'Rechazado' }[status];
  }

  protected expenseStatusSeverity(status: CashExpense['status']): 'warn' | 'success' | 'danger' {
    return { pending: 'warn' as const, approved: 'success' as const, rejected: 'danger' as const }[
      status
    ];
  }

  protected closureStatusLabel(status: 'draft' | 'submitted' | 'validated'): string {
    return { draft: 'Sin enviar', submitted: 'Enviado', validated: 'Validado' }[status];
  }

  protected closureStatusSeverity(
    status: 'draft' | 'submitted' | 'validated',
  ): 'secondary' | 'warn' | 'success' {
    return {
      draft: 'secondary' as const,
      submitted: 'warn' as const,
      validated: 'success' as const,
    }[status];
  }
}
