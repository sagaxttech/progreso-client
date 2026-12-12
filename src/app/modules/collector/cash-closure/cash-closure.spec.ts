import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CollectorCashDay } from '../../../core/models/cash-closure.model';
import CollectorCashClosure from './cash-closure';
import { CollectorCashClosureStore } from './collector-cash-closure.store';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('CollectorCashClosure operationId lifecycle', () => {
  const requestExpense = vi.fn<CollectorCashClosureStore['requestExpense']>();
  const requestAllowance = vi.fn<CollectorCashClosureStore['requestAllowance']>();

  function createComponent() {
    const store = {
      businessDate: signal('2026-12-12'),
      day: signal<CollectorCashDay | null>(null),
      loading: signal(false),
      saving: signal(false),
      error: signal<string | null>(null),
      expectedCash: signal(0),
      load: vi.fn().mockResolvedValue(undefined),
      clearError: vi.fn(),
      requestExpense,
      requestAllowance,
      submitClosure: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [{ provide: CollectorCashClosureStore, useValue: store }],
    });
    TestBed.overrideComponent(CollectorCashClosure, {
      set: { template: '', imports: [] },
    });

    const fixture = TestBed.createComponent(CollectorCashClosure);
    return fixture.componentInstance as unknown as {
      openExpenseDialog(): void;
      submitExpense(): void;
      expenseModel: ReturnType<
        typeof signal<{ category: 'fuel'; amount: number; description: string }>
      >;
      openAllowanceDialog(): void;
      submitAllowance(): void;
      allowanceModel: ReturnType<typeof signal<{ amount: number; notes: string }>>;
    };
  }

  beforeEach(() => {
    requestExpense.mockReset();
    requestAllowance.mockReset();
  });

  afterEach(() => TestBed.resetTestingModule());

  it('reuses the expense operationId on retry and rotates it after success or reopening', async () => {
    requestExpense
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const page = createComponent();
    const submitAndSettle = async (expectedCalls: number) => {
      page.expenseModel.set({ category: 'fuel', amount: 20, description: 'Gasolina' });
      page.submitExpense();
      await vi.waitFor(() => expect(requestExpense).toHaveBeenCalledTimes(expectedCalls));
      await new Promise((resolve) => setTimeout(resolve));
    };

    page.openExpenseDialog();
    await submitAndSettle(1); // lost response / failed
    await submitAndSettle(2); // retry in same dialog -> succeeds and rotates key
    await submitAndSettle(3); // next submission -> uses rotated key
    page.openExpenseDialog(); // reopen dialog -> rotates key again
    await submitAndSettle(4);

    const [failed, retried, next, reopened] = requestExpense.mock.calls.map(
      ([input]) => input.operationId,
    );
    expect(failed).toMatch(UUID_V4);
    expect(retried).toBe(failed);
    expect(next).toMatch(UUID_V4);
    expect(next).not.toBe(retried);
    expect(reopened).toMatch(UUID_V4);
    expect(reopened).not.toBe(next);
  });

  it('reuses the allowance operationId on retry and rotates it after success or reopening', async () => {
    requestAllowance
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const page = createComponent();
    const submitAndSettle = async (expectedCalls: number) => {
      page.allowanceModel.set({ amount: 30, notes: 'Movilidad ruta' });
      page.submitAllowance();
      await vi.waitFor(() => expect(requestAllowance).toHaveBeenCalledTimes(expectedCalls));
      await new Promise((resolve) => setTimeout(resolve));
    };

    page.openAllowanceDialog();
    await submitAndSettle(1);
    await submitAndSettle(2);
    await submitAndSettle(3);
    page.openAllowanceDialog();
    await submitAndSettle(4);

    const [failed, retried, next, reopened] = requestAllowance.mock.calls.map(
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
