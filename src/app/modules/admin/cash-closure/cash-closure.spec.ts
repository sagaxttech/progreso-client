import '@angular/common/locales/global/es-PE';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MessageService } from 'primeng/api';
import { emptyCashDayBreakdown } from '../../../core/calculations/cash-closure-calculations';
import { AccessPermission } from '../../../core/models/access-control.model';
import { CashClosure, CollectorCashDay } from '../../../core/models/cash-closure.model';
import { VoidReasonCode } from '../../../core/models/void-reason.model';
import { AccessControlService } from '../../../core/services/access-control.service';
import AdminCashClosure from './cash-closure';
import { CashClosureStore } from './cash-closure.store';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const selectedDay = {
  collectorId: 'collector-1',
  collectorName: 'Iván Prueba',
  businessDate: '2026-12-26',
} as CollectorCashDay;

describe('AdminCashClosure register-expense operationId lifecycle', () => {
  const registerExpense = vi.fn<CashClosureStore['registerExpense']>();

  function createComponent() {
    const store = {
      businessDate: signal('2026-12-26'),
      selectedDay: signal<CollectorCashDay | null>(selectedDay),
      saving: signal(false),
      error: signal<string | null>(null),
      load: vi.fn().mockResolvedValue(undefined),
      clearError: vi.fn(),
      registerExpense,
    };

    TestBed.configureTestingModule({
      providers: [
        MessageService,
        { provide: CashClosureStore, useValue: store },
        { provide: AccessControlService, useValue: { can: () => true } },
      ],
    });
    TestBed.overrideComponent(AdminCashClosure, {
      set: { template: '', imports: [] },
    });

    const fixture = TestBed.createComponent(AdminCashClosure);
    return fixture.componentInstance as unknown as {
      openExpenseDialog(): void;
      submitExpense(): void;
      expenseModel: ReturnType<
        typeof signal<{ category: 'other'; amount: number; description: string }>
      >;
    };
  }

  beforeEach(() => registerExpense.mockReset());

  afterEach(() => TestBed.resetTestingModule());

  it('registers for the selected collector, reuses the operationId on retry and rotates it after success or reopening', async () => {
    registerExpense
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const page = createComponent();
    const submitAndSettle = async (expectedCalls: number) => {
      page.expenseModel.set({ category: 'other', amount: 40, description: ' Viático ' });
      page.submitExpense();
      await vi.waitFor(() => expect(registerExpense).toHaveBeenCalledTimes(expectedCalls));
      await new Promise((resolve) => setTimeout(resolve));
    };

    page.openExpenseDialog();
    await submitAndSettle(1); // lost response / failed
    await submitAndSettle(2); // retry in same dialog -> succeeds and rotates key
    await submitAndSettle(3); // next submission -> uses rotated key
    page.openExpenseDialog(); // reopen dialog -> rotates key again
    await submitAndSettle(4);

    expect(registerExpense).toHaveBeenCalledWith(
      expect.objectContaining({
        collectorId: 'collector-1',
        category: 'other',
        amount: 40,
        description: 'Viático',
      }),
    );
    const [failed, retried, next, reopened] = registerExpense.mock.calls.map(
      ([input]) => input.operationId,
    );
    expect(failed).toMatch(UUID_V4);
    expect(retried).toBe(failed);
    expect(next).toMatch(UUID_V4);
    expect(next).not.toBe(retried);
    expect(reopened).toMatch(UUID_V4);
    expect(reopened).not.toBe(next);
  });
});

interface OpeningVoidPage {
  canRegisterOpening(): boolean;
  canVoidOpening(): boolean;
  isSundayBusinessDate(): boolean;
  closureDifference(): number;
  voidOpeningPreview(): {
    expectedBefore: number;
    expectedAfter: number;
    differenceAfter: number | null;
  } | null;
  voidOpeningDialogVisible(): boolean;
  voidOpeningModel: { set(value: { reasonCode: VoidReasonCode | ''; customReason: string }): void };
  openVoidOpeningDialog(): void;
  submitVoidOpening(): void;
}

describe('AdminCashClosure opening void', () => {
  const voidOpening = vi.fn<CashClosureStore['voidOpening']>();

  function cashDay(openingAmount: number, closure: CashClosure | null = null): CollectorCashDay {
    return {
      collectorId: 'collector-1',
      collectorName: 'Miguel Prueba',
      businessDate: '2026-12-27',
      breakdown: { ...emptyCashDayBreakdown('collector-1', '2026-12-27'), openingAmount },
      closure,
      expenses: [],
      loans: [],
    };
  }

  function cashClosure(
    status: CashClosure['status'],
    deliveredAmount: number,
    differenceAmount: number,
  ): CashClosure {
    return {
      id: 'closure-1',
      collectorId: 'collector-1',
      businessDate: '2026-12-27',
      expectedAmount: deliveredAmount - differenceAmount,
      deliveredAmount,
      differenceAmount,
      status,
      observation: null,
      submittedAt: status === 'draft' ? null : '2026-12-27T23:00:00Z',
      validatedAt: status === 'validated' ? '2026-12-28T13:00:00Z' : null,
      validatedBy: status === 'validated' ? 'admin-1' : null,
    };
  }

  function createComponent(options: {
    day: CollectorCashDay;
    expectedCash?: number;
    denied?: AccessPermission[];
  }) {
    const denied = options.denied ?? [];
    const store = {
      businessDate: signal('2026-12-27'),
      selectedDay: signal<CollectorCashDay | null>(options.day),
      selectedExpectedCash: signal(options.expectedCash ?? 0),
      saving: signal(false),
      error: signal<string | null>(null),
      load: vi.fn().mockResolvedValue(undefined),
      clearError: vi.fn(),
      voidOpening,
    };

    TestBed.configureTestingModule({
      providers: [
        MessageService,
        { provide: CashClosureStore, useValue: store },
        {
          provide: AccessControlService,
          useValue: { can: (permission: AccessPermission) => !denied.includes(permission) },
        },
      ],
    });
    TestBed.overrideComponent(AdminCashClosure, {
      set: { template: '', imports: [] },
    });

    const fixture = TestBed.createComponent(AdminCashClosure);
    const toast = vi.spyOn(fixture.debugElement.injector.get(MessageService), 'add');
    return { store, toast, page: fixture.componentInstance as unknown as OpeningVoidPage };
  }

  beforeEach(() => voidOpening.mockReset());

  afterEach(() => TestBed.resetTestingModule());

  it('voids the opening with the label of the chosen reason and confirms it', async () => {
    voidOpening.mockResolvedValue(true);
    const { page, toast } = createComponent({ day: cashDay(1500), expectedCash: 1500 });

    page.openVoidOpeningDialog();
    page.voidOpeningModel.set({ reasonCode: 'opening_wrong_date', customReason: '' });
    page.submitVoidOpening();

    await vi.waitFor(() => expect(page.voidOpeningDialogVisible()).toBe(false));
    expect(voidOpening).toHaveBeenCalledTimes(1);
    expect(voidOpening).toHaveBeenCalledWith({
      collectorId: 'collector-1',
      reason: 'Apertura registrada en la fecha equivocada',
    });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'success', summary: 'Apertura anulada' }),
    );
  });

  it('does not void while the "Otro" reason has fewer than 5 characters', async () => {
    voidOpening.mockResolvedValue(true);
    const { page } = createComponent({ day: cashDay(1500), expectedCash: 1500 });

    page.openVoidOpeningDialog();
    page.voidOpeningModel.set({ reasonCode: 'other', customReason: ' abc ' });
    page.submitVoidOpening();
    await new Promise((resolve) => setTimeout(resolve));

    expect(voidOpening).not.toHaveBeenCalled();
    expect(page.voidOpeningDialogVisible()).toBe(true);

    page.voidOpeningModel.set({ reasonCode: 'other', customReason: ' Se cargó dos veces ' });
    page.submitVoidOpening();

    await vi.waitFor(() =>
      expect(voidOpening).toHaveBeenCalledWith({
        collectorId: 'collector-1',
        reason: 'Se cargó dos veces',
      }),
    );
  });

  const visibilityCases: {
    scenario: string;
    day: CollectorCashDay;
    denied: AccessPermission[];
    canVoid: boolean;
    canRegister: boolean;
  }[] = [
    {
      scenario: 'opening registered',
      day: cashDay(1500),
      denied: [],
      canVoid: true,
      canRegister: false,
    },
    { scenario: 'no opening yet', day: cashDay(0), denied: [], canVoid: false, canRegister: true },
    {
      scenario: 'validated day',
      day: cashDay(1500, cashClosure('validated', 0, -1500)),
      denied: [],
      canVoid: false,
      canRegister: false,
    },
    {
      scenario: 'user without cash_closure.validate',
      day: cashDay(1500),
      denied: ['cash_closure.validate'],
      canVoid: false,
      canRegister: false,
    },
  ];

  it.each(visibilityCases)(
    '$scenario: void $canVoid, register $canRegister',
    ({ day, denied, canVoid, canRegister }) => {
      const { page } = createComponent({ day, denied });

      expect(page.canVoidOpening()).toBe(canVoid);
      expect(page.canRegisterOpening()).toBe(canRegister);
    },
  );

  it('previews the expected cash after the void and the difference of a submitted closure', () => {
    // differenceAmount was stored when the closure was sent; the screen recomputes it.
    const { page, store } = createComponent({
      day: cashDay(1500, cashClosure('submitted', 120, -1450)),
      expectedCash: 1620,
    });

    expect(page.closureDifference()).toBe(-1500);
    expect(page.voidOpeningPreview()).toEqual({
      expectedBefore: 1620,
      expectedAfter: 120,
      differenceAfter: 0,
    });

    store.selectedDay.set(cashDay(1500, cashClosure('draft', 0, 0)));
    expect(page.voidOpeningPreview()?.differenceAfter).toBeNull();
  });

  it('flags a Sunday business date', () => {
    const { page, store } = createComponent({ day: cashDay(0) });

    expect(page.isSundayBusinessDate()).toBe(true);
    store.businessDate.set('2026-12-28');
    expect(page.isSundayBusinessDate()).toBe(false);
  });
});
