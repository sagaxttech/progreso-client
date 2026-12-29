import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { MessageService } from 'primeng/api';
import { CashExpenseChange } from '../../core/models/cash-closure.model';
import { CorrectionRequestChange } from '../../core/models/correction-request.model';
import { UserRole } from '../../core/models/profile.model';
import { AccessControlService } from '../../core/services/access-control.service';
import {
  CORRECTION_REQUEST_REPOSITORY,
  CorrectionRequestRepository,
} from '../../core/repositories/correction-request.repository';
import { ThemeService } from '../../core/services/theme.service';
import { AuthService } from '../../modules/auth/auth.service';
import { CorrectionRequestsStore } from '../../modules/correction-requests/correction-requests.store';
import { CashExpenseNotificationsStore } from '../../modules/admin/cash-closure/cash-expense-notifications.store';
import { Topbar } from './topbar';

const change = (overrides: Partial<CorrectionRequestChange>): CorrectionRequestChange => ({
  eventType: 'INSERT',
  requestId: 'request-1',
  requestType: 'void_payment',
  status: 'pending',
  loanId: 'loan-1',
  paymentId: 'payment-1',
  requestedBy: 'collector-1',
  handledBy: null,
  handledAt: null,
  resolutionNote: null,
  ...overrides,
});

describe('Topbar', () => {
  let emitChange: (change: CorrectionRequestChange) => void;
  let messageService: { add: ReturnType<typeof vi.fn<MessageService['add']>> };
  let cashExpenseChanges: Subject<CashExpenseChange>;
  let cashExpenseNotifications: {
    pendingCount: ReturnType<typeof signal<number>>;
    changes$: Subject<CashExpenseChange>;
    errors$: Subject<string>;
    initializeNotifications: ReturnType<typeof vi.fn>;
    disconnectNotifications: ReturnType<typeof vi.fn>;
    reconcileNotificationsOnVisibility: ReturnType<typeof vi.fn>;
  };

  async function renderFor(role: UserRole) {
    messageService = { add: vi.fn<MessageService['add']>() };
    cashExpenseChanges = new Subject<CashExpenseChange>();
    cashExpenseNotifications = {
      pendingCount: signal(2),
      changes$: cashExpenseChanges,
      errors$: new Subject<string>(),
      initializeNotifications: vi.fn().mockResolvedValue(undefined),
      disconnectNotifications: vi.fn(),
      reconcileNotificationsOnVisibility: vi.fn().mockResolvedValue(undefined),
    };
    const repository: Partial<CorrectionRequestRepository> = {
      list: vi.fn<CorrectionRequestRepository['list']>().mockResolvedValue([]),
      listMine: vi.fn<CorrectionRequestRepository['listMine']>().mockResolvedValue([]),
      countPending: vi.fn<CorrectionRequestRepository['countPending']>().mockResolvedValue(0),
      countMineUnread: vi.fn<CorrectionRequestRepository['countMineUnread']>().mockResolvedValue(0),
      subscribe: vi
        .fn<CorrectionRequestRepository['subscribe']>()
        .mockImplementation((_subscription, onChange) => {
          emitChange = onChange;
          return () => undefined;
        }),
    };

    TestBed.configureTestingModule({
      providers: [
        CorrectionRequestsStore,
        {
          provide: CashExpenseNotificationsStore,
          useValue: cashExpenseNotifications,
        },
        {
          provide: AccessControlService,
          useValue: {
            can: vi.fn().mockReturnValue(role === 'admin'),
          },
        },
        { provide: CORRECTION_REQUEST_REPOSITORY, useValue: repository },
        { provide: MessageService, useValue: messageService },
        { provide: ThemeService, useValue: {} },
        {
          provide: AuthService,
          useValue: {
            currentUser: signal({ id: `${role}-1`, role }),
            isCollector: signal(role === 'collector'),
            isAuthenticated: signal(true),
            mustChangePin: signal(false),
          },
        },
      ],
    });
    TestBed.overrideComponent(Topbar, {
      set: { template: '<span>{{ notificationCount() }}</span>', imports: [] },
    });

    const fixture = TestBed.createComponent(Topbar);
    await fixture.whenStable();
    return fixture;
  }

  it('shows one toast per new request, even when several arrive in the same tick', async () => {
    const fixture = await renderFor('admin');

    emitChange(change({ requestId: 'request-1' }));
    emitChange(change({ requestId: 'request-2' }));
    await fixture.whenStable();

    expect(messageService.add).toHaveBeenCalledTimes(2);
    expect(messageService.add).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'info', summary: 'Nueva solicitud' }),
    );
  });

  it('counts pending expenses and shows a toast for an incoming admin request', async () => {
    const fixture = await renderFor('admin');

    expect(fixture.nativeElement.textContent.trim()).toBe('2');
    expect(cashExpenseNotifications.initializeNotifications).toHaveBeenCalledWith('admin-1');

    cashExpenseChanges.next({
      eventType: 'INSERT',
      businessDate: '2026-12-29',
      status: 'pending',
    });
    await fixture.whenStable();

    expect(messageService.add).toHaveBeenCalledWith({
      severity: 'info',
      summary: 'Nuevo gasto pendiente',
      detail: 'Un cobrador envió un gasto operativo para revisar.',
      life: 5000,
    });
  });

  it('does not initialize cash-expense notifications for collectors', async () => {
    const fixture = await renderFor('collector');

    expect(cashExpenseNotifications.initializeNotifications).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent.trim()).toBe('0');
  });

  it('tells the collector when one of their requests is approved', async () => {
    const fixture = await renderFor('collector');

    emitChange(
      change({
        eventType: 'UPDATE',
        status: 'resolved',
        handledBy: 'admin-1',
        resolutionNote: 'Pago duplicado confirmado.',
      }),
    );
    await fixture.whenStable();

    expect(messageService.add).toHaveBeenCalledOnce();
    expect(messageService.add).toHaveBeenCalledWith({
      severity: 'success',
      summary: 'Solicitud aprobada',
      detail: 'Pago duplicado confirmado.',
      life: 6000,
    });
  });

  it('delegates tab visibility refreshes to the store visibility cooldown check', async () => {
    const fixture = await renderFor('collector');
    const store = TestBed.inject(CorrectionRequestsStore);
    const visibilitySpy = vi.spyOn(store, 'reconcileNotificationsOnVisibility').mockResolvedValue();

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.destroy();

    expect(visibilitySpy).toHaveBeenCalledOnce();
  });
});
