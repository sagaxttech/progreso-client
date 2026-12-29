import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { AppError } from '../../../core/errors/app-error';
import {
  CashExpenseChange,
  CashExpenseRealtimeStatus,
} from '../../../core/models/cash-closure.model';
import { CASH_CLOSURE_REPOSITORY } from '../../../core/repositories/cash-closure.repository';
import { AccessControlService } from '../../../core/services/access-control.service';

@Injectable()
export class CashExpenseNotificationsStore {
  private readonly repository = inject(CASH_CLOSURE_REPOSITORY);
  private readonly accessControl = inject(AccessControlService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly changes = new Subject<CashExpenseChange>();
  private readonly errors = new Subject<string>();
  private unsubscribe: (() => void) | null = null;
  private userId: string | null = null;
  private lifecycleSequence = 0;
  private countRequestSequence = 0;

  readonly pendingCount = signal(0);
  readonly error = signal<string | null>(null);
  readonly changes$ = this.changes.asObservable();
  readonly errors$ = this.errors.asObservable();

  constructor() {
    this.destroyRef.onDestroy(() => this.disconnectNotifications());
  }

  async initializeNotifications(userId: string): Promise<void> {
    this.disconnectNotifications();
    const lifecycleSequence = this.lifecycleSequence;
    const hasAccess = await this.accessControl.ensureLoaded();
    if (
      lifecycleSequence !== this.lifecycleSequence ||
      !hasAccess ||
      !this.accessControl.can('cash_closure.view')
    ) {
      return;
    }

    this.userId = userId;
    this.unsubscribe = this.repository.subscribeToExpenseChanges(
      userId,
      (change) => {
        if (this.userId !== userId) return;
        this.changes.next(change);
        void this.reconcileNotifications();
      },
      (status) => this.handleRealtimeStatus(userId, status),
    );
    await this.reconcileNotifications();
  }

  async reconcileNotificationsOnVisibility(): Promise<void> {
    await this.reconcileNotifications();
  }

  disconnectNotifications(): void {
    this.lifecycleSequence += 1;
    this.countRequestSequence += 1;
    this.userId = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pendingCount.set(0);
    this.error.set(null);
  }

  private handleRealtimeStatus(userId: string, status: CashExpenseRealtimeStatus): void {
    if (this.userId !== userId) return;

    if (status === 'SUBSCRIBED') {
      void this.reconcileNotifications();
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      this.reportError('Se perdió la conexión en tiempo real de los gastos pendientes.');
    }
  }

  private async reconcileNotifications(): Promise<void> {
    const userId = this.userId;
    if (!userId) return;

    const requestSequence = ++this.countRequestSequence;
    try {
      const count = await this.repository.countPendingExpenses();
      if (userId !== this.userId || requestSequence !== this.countRequestSequence) return;
      this.pendingCount.set(count);
      this.error.set(null);
    } catch (error) {
      if (userId === this.userId && requestSequence === this.countRequestSequence) {
        this.reportError(
          AppError.from(error).message || 'No se pudieron actualizar los gastos pendientes.',
        );
      }
    }
  }

  private reportError(message: string): void {
    if (this.error() === message) return;
    this.error.set(message);
    this.errors.next(message);
  }
}
