import { TestBed } from '@angular/core/testing';
import {
  CashExpenseChange,
  CashExpenseRealtimeStatus,
} from '../../../core/models/cash-closure.model';
import {
  CASH_CLOSURE_REPOSITORY,
  CashClosureRepository,
} from '../../../core/repositories/cash-closure.repository';
import { AccessControlService } from '../../../core/services/access-control.service';
import { CashExpenseNotificationsStore } from './cash-expense-notifications.store';

describe('CashExpenseNotificationsStore', () => {
  let store: CashExpenseNotificationsStore;
  let onChange: ((change: CashExpenseChange) => void) | undefined;
  let onStatus: ((status: CashExpenseRealtimeStatus) => void) | undefined;
  const unsubscribe = vi.fn();
  const countPendingExpenses = vi.fn<CashClosureRepository['countPendingExpenses']>();
  const subscribeToExpenseChanges = vi.fn<CashClosureRepository['subscribeToExpenseChanges']>();
  const repository: Partial<CashClosureRepository> = {
    countPendingExpenses,
    subscribeToExpenseChanges,
  };
  const accessControl = {
    ensureLoaded: vi.fn<AccessControlService['ensureLoaded']>(),
    can: vi.fn<AccessControlService['can']>(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    subscribeToExpenseChanges.mockImplementation((_userId, changeHandler, statusHandler) => {
      onChange = changeHandler;
      onStatus = statusHandler;
      return unsubscribe;
    });
    accessControl.ensureLoaded.mockResolvedValue(true);
    accessControl.can.mockReturnValue(true);
    onChange = undefined;
    onStatus = undefined;
    TestBed.configureTestingModule({
      providers: [
        CashExpenseNotificationsStore,
        { provide: CASH_CLOSURE_REPOSITORY, useValue: repository },
        { provide: AccessControlService, useValue: accessControl },
      ],
    });
    store = TestBed.inject(CashExpenseNotificationsStore);
  });

  it('loads the pending count and subscribes for the authenticated administrator', async () => {
    countPendingExpenses.mockResolvedValue(2);

    await store.initializeNotifications('admin-1');

    expect(subscribeToExpenseChanges).toHaveBeenCalledOnce();
    expect(subscribeToExpenseChanges).toHaveBeenCalledWith(
      'admin-1',
      expect.any(Function),
      expect.any(Function),
    );
    expect(store.pendingCount()).toBe(2);
  });

  it('reconciles the count and emits matching-date changes after an expense event', async () => {
    countPendingExpenses.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const changes: CashExpenseChange[] = [];
    store.changes$.subscribe((change) => changes.push(change));
    const newExpense: CashExpenseChange = {
      eventType: 'INSERT',
      businessDate: '2026-12-28',
      status: 'pending',
    };

    await store.initializeNotifications('admin-1');
    onChange?.(newExpense);

    await vi.waitFor(() => {
      expect(store.pendingCount()).toBe(1);
    });
    expect(changes).toEqual([newExpense]);
  });

  it('reconciles persisted counts when Realtime reconnects', async () => {
    countPendingExpenses.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await store.initializeNotifications('admin-1');
    onStatus?.('SUBSCRIBED');

    await vi.waitFor(() => {
      expect(store.pendingCount()).toBe(3);
    });
  });

  it('keeps a newer event reconciliation when an older count query resolves last', async () => {
    let resolveInitialCount: ((count: number) => void) | undefined;
    let resolveEventCount: ((count: number) => void) | undefined;
    countPendingExpenses
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveInitialCount = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveEventCount = resolve;
        }),
      );

    const initializing = store.initializeNotifications('admin-1');
    await vi.waitFor(() => expect(subscribeToExpenseChanges).toHaveBeenCalledOnce());
    onChange?.({
      eventType: 'INSERT',
      businessDate: '2026-12-29',
      status: 'pending',
    });

    resolveEventCount?.(2);
    await vi.waitFor(() => expect(store.pendingCount()).toBe(2));
    resolveInitialCount?.(1);
    await initializing;

    expect(store.pendingCount()).toBe(2);
  });

  it('cleans up the Realtime subscription and resets state on disconnect', async () => {
    countPendingExpenses.mockResolvedValue(2);
    await store.initializeNotifications('admin-1');

    store.disconnectNotifications();

    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(store.pendingCount()).toBe(0);
  });

  it('does not read or subscribe to expenses without cash-closure permission', async () => {
    accessControl.can.mockReturnValue(false);

    await store.initializeNotifications('supervisor-1');

    expect(countPendingExpenses).not.toHaveBeenCalled();
    expect(subscribeToExpenseChanges).not.toHaveBeenCalled();
  });
});
