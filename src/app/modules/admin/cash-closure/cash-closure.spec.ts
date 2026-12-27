import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CollectorCashDay } from '../../../core/models/cash-closure.model';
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
