import { TestBed } from '@angular/core/testing';
import { SUPABASE } from '../supabase/supabase-client';
import { SupabaseCashClosureRepository } from './supabase-cash-closure.repository';

// EN
/** A query-builder stub that stays chainable through any number of .select()/.eq()/.order()
 * calls and resolves to `result` the moment it is awaited — avoids hard-coding how many
 * `.eq()` calls each query makes (that depends on whether a collectorId filter is present). */

// ES
/** Un componente auxiliar para la construcción de consultas que permite el encadenamiento de cualquier número de llamadas a `.select()`, `.eq()` u `.order()`,
 *  y que se resuelve en `result` en el momento en que se utiliza `await`. Esto evita tener que definir de forma fija cuántas llamadas a `.eq()` realiza cada consulta (lo cual depende de si existe
 *  o no un filtro `collectorId`). */

function chain(result: { data: unknown; error: unknown; count?: number | null }) {
  const node: Record<string, unknown> = {};
  node['select'] = vi.fn(() => node);
  node['eq'] = vi.fn(() => node);
  node['order'] = vi.fn(() => node);
  node['then'] = (resolve: (value: unknown) => unknown) => resolve(result);
  return node;
}

describe('SupabaseCashClosureRepository', () => {
  const from = vi.fn<(table: string) => unknown>();
  const rpc = vi.fn();
  const getUser = vi.fn();
  const channelOn = vi.fn();
  const channelSubscribe = vi.fn();
  const removeChannel = vi.fn().mockResolvedValue('ok');
  const channel = { on: channelOn, subscribe: channelSubscribe };
  const createChannel = vi.fn();
  let repository: SupabaseCashClosureRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    channelOn.mockReturnValue(channel);
    channelSubscribe.mockReturnValue(channel);
    createChannel.mockReturnValue(channel);
    TestBed.configureTestingModule({
      providers: [
        SupabaseCashClosureRepository,
        {
          provide: SUPABASE,
          useValue: { from, rpc, auth: { getUser }, channel: createChannel, removeChannel },
        },
      ],
    });
    repository = TestBed.inject(SupabaseCashClosureRepository);
  });

  it('lists active collectors', async () => {
    from.mockReturnValueOnce(
      chain({
        data: [{ id: 'collector-1', full_name: 'Pedro Castillo' }],
        error: null,
      }),
    );

    await expect(repository.listActiveCollectors()).resolves.toEqual([
      { id: 'collector-1', fullName: 'Pedro Castillo' },
    ]);
  });

  it('counts pending expenses without fetching their financial details', async () => {
    from.mockReturnValueOnce(chain({ data: null, error: null, count: 2 }));

    await expect(repository.countPendingExpenses()).resolves.toBe(2);
    expect(from).toHaveBeenCalledWith('cash_expenses');
  });

  it('subscribes to expense changes and removes the channel on cleanup', () => {
    const onChange = vi.fn();
    const onStatus = vi.fn();

    const unsubscribe = repository.subscribeToExpenseChanges('admin-1', onChange, onStatus);

    expect(createChannel).toHaveBeenCalledWith('cash-expenses:admin-1');
    expect(channelOn).toHaveBeenCalledWith(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cash_expenses' },
      expect.any(Function),
    );

    const realtimeCallback = channelOn.mock.calls[0]?.[2] as
      | ((payload: {
          eventType: 'INSERT';
          new: { business_date: string; status: 'pending' };
        }) => void)
      | undefined;
    realtimeCallback?.({
      eventType: 'INSERT',
      new: { business_date: '2026-12-29', status: 'pending' },
    });
    expect(onChange).toHaveBeenCalledWith({
      eventType: 'INSERT',
      businessDate: '2026-12-29',
      status: 'pending',
    });

    const statusCallback = channelSubscribe.mock.calls[0]?.[0] as
      ((status: 'SUBSCRIBED') => void) | undefined;
    statusCallback?.('SUBSCRIBED');
    expect(onStatus).toHaveBeenCalledWith('SUBSCRIBED');

    unsubscribe();
    expect(removeChannel).toHaveBeenCalledWith(channel);
  });

  it('maps a full breakdown, closure, and expenses for a collector day', async () => {
    from
      .mockReturnValueOnce(
        chain({
          data: [
            {
              collector_id: 'collector-1',
              business_date: '2026-10-25',
              opening_amount: 1000,
              allowance_amount: 100,
              cash_collected_amount: 650,
              yape_collected_amount: 200,
              plin_collected_amount: 0,
              transfer_collected_amount: 0,
              voided_cash_amount: 30,
              same_day_voided_cash_amount: 20,
              same_day_voided_digital_amount: 15,
              loan_disbursement_amount: 600,
              loan_void_amount: 100,
              same_day_loan_void_amount: 60,
              operating_expense_amount: 50,
              renewed_balance_amount: 281,
            },
          ],
          error: null,
        }),
      )
      .mockReturnValueOnce(
        chain({
          data: [
            {
              id: 'closure-1',
              collector_id: 'collector-1',
              business_date: '2026-10-25',
              expected_amount: 1100,
              delivered_amount: 1100,
              difference_amount: 0,
              status: 'submitted',
              observation: null,
              submitted_at: '2026-10-25T20:00:00Z',
              validated_at: null,
              validated_by: null,
            },
          ],
          error: null,
        }),
      )
      .mockReturnValueOnce(
        chain({
          data: [
            {
              id: 'expense-1',
              collector_id: 'collector-1',
              business_date: '2026-10-25',
              category: 'fuel',
              amount: 50,
              description: 'Combustible',
              status: 'approved',
              cash_movement_id: 'movement-1',
              requested_by: 'collector-1',
              reviewed_by: 'admin-1',
              reviewed_at: '2026-10-25T19:00:00Z',
              rejection_reason: null,
              created_at: '2026-10-25T18:00:00Z',
            },
          ],
          error: null,
        }),
      );

    getUser.mockResolvedValue({ data: { user: { id: 'collector-1' } }, error: null });

    const day = await repository.getOwnDay('2026-10-25');

    expect(day.breakdown).toEqual({
      collectorId: 'collector-1',
      businessDate: '2026-10-25',
      openingAmount: 1000,
      allowanceAmount: 100,
      cashCollectedAmount: 650,
      yapeCollectedAmount: 200,
      plinCollectedAmount: 0,
      transferCollectedAmount: 0,
      voidedCashAmount: 30,
      sameDayVoidedCashAmount: 20,
      sameDayVoidedDigitalAmount: 15,
      loanDisbursementAmount: 600,
      loanVoidAmount: 100,
      sameDayLoanVoidAmount: 60,
      operatingExpenseAmount: 50,
      renewedBalanceAmount: 281,
    });
    expect(day.closure).toMatchObject({
      id: 'closure-1',
      status: 'submitted',
      deliveredAmount: 1100,
    });
    expect(day.expenses).toEqual([
      expect.objectContaining({ id: 'expense-1', category: 'fuel', status: 'approved' }),
    ]);
    expect(day.loans).toEqual([]);
    expect(from).not.toHaveBeenCalledWith('collector_cash_day_loans');
  });

  it('returns an empty day when the collector has no movements yet', async () => {
    from
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }));
    getUser.mockResolvedValue({ data: { user: { id: 'collector-2' } }, error: null });

    const day = await repository.getOwnDay('2026-10-25');

    expect(day.breakdown.openingAmount).toBe(0);
    expect(day.closure).toBeNull();
    expect(day.expenses).toEqual([]);
  });

  it('fills in a zero-valued day for every active collector in listDay', async () => {
    from
      .mockReturnValueOnce(
        chain({
          data: [
            { id: 'collector-1', full_name: 'Pedro Castillo' },
            { id: 'collector-2', full_name: 'Luis Ramos' },
          ],
          error: null,
        }),
      )
      .mockReturnValueOnce(
        chain({
          data: [
            {
              collector_id: 'collector-1',
              business_date: '2026-10-25',
              opening_amount: 1000,
              allowance_amount: 0,
              cash_collected_amount: 0,
              yape_collected_amount: 0,
              plin_collected_amount: 0,
              transfer_collected_amount: 0,
              voided_cash_amount: 0,
              loan_disbursement_amount: 0,
              operating_expense_amount: 0,
            },
          ],
          error: null,
        }),
      )
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }));

    const days = await repository.listDay('2026-10-25');

    expect(days).toHaveLength(2);
    expect(days[0].breakdown.openingAmount).toBe(1000);
    expect(days[0].breakdown.renewedBalanceAmount).toBe(0);
    expect(days[1].breakdown.openingAmount).toBe(0);
    expect(days[1].closure).toBeNull();
    expect(days[1].loans).toEqual([]);
  });

  it('lists the loans of the day for each collector in listDay', async () => {
    from
      .mockReturnValueOnce(
        chain({
          data: [
            { id: 'collector-1', full_name: 'Pedro Castillo' },
            { id: 'collector-2', full_name: 'Luis Ramos' },
          ],
          error: null,
        }),
      )
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(
        chain({
          data: [
            {
              collector_id: 'collector-1',
              business_date: '2026-12-26',
              movement_id: 'movement-1',
              loan_id: 'loan-1',
              customer_id: 'customer-1',
              customer_name: 'Merly Torres',
              is_renewal: true,
              principal_amount: 400,
              cash_amount: 119,
              renewed_balance_amount: 281,
              voided_same_day: false,
              loan_status: 'active',
              occurred_at: '2026-12-26T15:00:00Z',
            },
            {
              collector_id: 'collector-2',
              business_date: '2026-12-26',
              movement_id: 'movement-2',
              loan_id: 'loan-2',
              customer_id: 'customer-2',
              customer_name: null,
              is_renewal: null,
              principal_amount: null,
              cash_amount: 250,
              renewed_balance_amount: 0,
              voided_same_day: true,
              loan_status: null,
              occurred_at: '2026-12-26T16:00:00Z',
            },
            {
              collector_id: null,
              business_date: '2026-12-26',
              movement_id: 'movement-3',
              loan_id: null,
              customer_id: null,
              customer_name: null,
              is_renewal: null,
              principal_amount: null,
              cash_amount: 100,
              renewed_balance_amount: 0,
              voided_same_day: false,
              loan_status: null,
              occurred_at: '2026-12-26T17:00:00Z',
            },
          ],
          error: null,
        }),
      );

    const days = await repository.listDay('2026-12-26');

    expect(from).toHaveBeenLastCalledWith('collector_cash_day_loans');
    expect(days[0].loans).toEqual([
      {
        movementId: 'movement-1',
        loanId: 'loan-1',
        customerId: 'customer-1',
        customerName: 'Merly Torres',
        isRenewal: true,
        principalAmount: 400,
        cashAmount: 119,
        renewedBalanceAmount: 281,
        voidedSameDay: false,
        loanStatus: 'active',
        occurredAt: '2026-12-26T15:00:00Z',
      },
    ]);
    // A loan hidden by RLS only shows its cash, which then stands for its capital.
    expect(days[1].loans).toEqual([
      expect.objectContaining({
        movementId: 'movement-2',
        customerName: null,
        isRenewal: false,
        principalAmount: 250,
        cashAmount: 250,
        voidedSameDay: true,
        loanStatus: null,
      }),
    ]);
  });

  it('fails listDay when the loans of the day cannot be loaded', async () => {
    from
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(chain({ data: [], error: null }))
      .mockReturnValueOnce(
        chain({ data: null, error: { code: 'PGRST205', message: 'relation not found' } }),
      );

    await expect(repository.listDay('2026-12-26')).rejects.toMatchObject({
      code: 'SUPABASE_RPC',
      message: 'No se pudieron cargar los préstamos del día.',
    });
  });

  it('registers an opening float via RPC', async () => {
    rpc.mockResolvedValue({ data: [{}], error: null });

    await repository.registerOpening({
      collectorId: 'collector-1',
      businessDate: '2026-10-25',
      amount: 1000,
      notes: 'Apertura',
    });

    expect(rpc).toHaveBeenCalledWith('register_cash_opening', {
      p_collector_id: 'collector-1',
      p_business_date: '2026-10-25',
      p_amount: 1000,
      p_notes: 'Apertura',
    });
  });

  it('updates an opening float via RPC with an audit reason', async () => {
    rpc.mockResolvedValue({ data: [{}], error: null });

    await repository.updateOpening({
      collectorId: 'collector-1',
      businessDate: '2026-10-25',
      amount: 1250,
      reason: 'Corrección por error de digitación',
    });

    expect(rpc).toHaveBeenCalledWith('update_cash_opening', {
      p_collector_id: 'collector-1',
      p_business_date: '2026-10-25',
      p_amount: 1250,
      p_reason: 'Corrección por error de digitación',
    });
  });

  it('explains why opening edits are blocked after closure submission', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: '22023',
        message: 'Opening float cannot be edited after cash closure submission',
      },
    });

    await expect(
      repository.updateOpening({
        collectorId: 'collector-1',
        businessDate: '2026-10-25',
        amount: 1250,
        reason: 'Corrección por digitación',
      }),
    ).rejects.toMatchObject({
      message: 'La apertura solo puede editarse antes de enviar el cierre del cobrador.',
    });
  });

  it.each([
    [
      'Opening float has already been registered for this collector and date',
      'Ya se registró la apertura de este cobrador para esta fecha.',
    ],
    [
      'Only administrators or supervisors may register an opening float',
      'Solo un administrador o supervisor puede registrar la apertura.',
    ],
  ])('translates the opening error %s', async (databaseMessage, expectedMessage) => {
    rpc.mockResolvedValue({ data: null, error: { code: '23505', message: databaseMessage } });

    const promise = repository.registerOpening({
      collectorId: 'collector-1',
      businessDate: '2026-10-25',
      amount: 1000,
      notes: '',
    });

    await expect(promise).rejects.toMatchObject({ message: expectedMessage });
  });

  it('voids an opening float via RPC with the trimmed reason', async () => {
    rpc.mockResolvedValue({ data: [{ voided_amount: 1500, expected_cash: 80 }], error: null });

    await repository.voidOpening({
      collectorId: 'collector-1',
      businessDate: '2026-12-27',
      reason: '  Apertura registrada por error  ',
    });

    expect(rpc).toHaveBeenCalledWith('void_cash_opening', {
      p_collector_id: 'collector-1',
      p_business_date: '2026-12-27',
      p_reason: 'Apertura registrada por error',
    });
  });

  it.each([
    [
      '42501',
      'Required access permission is missing',
      'AUTH_UNAUTHORIZED',
      'No tienes permiso para anular aperturas.',
    ],
    [
      '42501',
      'Only administrators or supervisors may void an opening float',
      'AUTH_UNAUTHORIZED',
      'No tienes permiso para anular aperturas.',
    ],
    [
      '22023',
      'Void reason must contain between 5 and 1000 characters',
      'VALIDATION',
      'Escribe el motivo de la anulación (entre 5 y 1000 caracteres).',
    ],
    [
      '22023',
      'Cannot void an opening once the cash closure has been validated',
      'VALIDATION',
      'No se puede anular la apertura: el cierre de ese día ya fue validado.',
    ],
    [
      'P0001',
      'Cannot register cash movements once the cash closure has been validated',
      'VALIDATION',
      'No se puede anular la apertura: el cierre de ese día ya fue validado.',
    ],
    [
      '22023',
      'No opening float registered for this collector and date',
      'VALIDATION',
      'Ese día no tiene apertura registrada. Actualiza la pantalla: puede que ya se haya anulado.',
    ],
  ])(
    'translates the void-opening error %s %s',
    async (code, databaseMessage, expectedCode, expectedMessage) => {
      rpc.mockResolvedValue({ data: null, error: { code, message: databaseMessage } });

      const promise = repository.voidOpening({
        collectorId: 'collector-1',
        businessDate: '2026-12-27',
        reason: 'Apertura registrada por error',
      });

      await expect(promise).rejects.toMatchObject({ code: expectedCode, message: expectedMessage });
    },
  );

  it('requests a cash expense via RPC and maps the pending result', async () => {
    rpc.mockResolvedValue({
      data: [
        {
          expense_id: 'expense-1',
          collector_id: 'collector-1',
          business_date: '2026-10-25',
          category: 'fuel',
          amount: 50,
          status: 'pending',
        },
      ],
      error: null,
    });

    await expect(
      repository.requestExpense({
        businessDate: '2026-10-25',
        category: 'fuel',
        amount: 50,
        description: 'Combustible para la ruta',
      }),
    ).resolves.toMatchObject({ id: 'expense-1', category: 'fuel', status: 'pending', amount: 50 });

    expect(rpc).toHaveBeenCalledWith('request_cash_expense', {
      p_business_date: '2026-10-25',
      p_category: 'fuel',
      p_amount: 50,
      p_description: 'Combustible para la ruta',
      p_collector_id: undefined,
    });
  });

  it('registers an approved expense for a collector via RPC', async () => {
    rpc.mockResolvedValue({ data: [{}], error: null });

    await repository.registerExpense({
      collectorId: 'collector-1',
      businessDate: '2026-12-26',
      category: 'other',
      amount: 40,
      description: '  Viático del día  ',
      operationId: 'op-register-1',
    });

    expect(rpc).toHaveBeenCalledWith('register_cash_expense', {
      p_collector_id: 'collector-1',
      p_business_date: '2026-12-26',
      p_category: 'other',
      p_amount: 40,
      p_description: 'Viático del día',
      p_operation_id: 'op-register-1',
    });
  });

  it('omits a blank description and a missing operation id when registering an expense', async () => {
    rpc.mockResolvedValue({ data: [{}], error: null });

    await repository.registerExpense({
      collectorId: 'collector-1',
      businessDate: '2026-12-26',
      category: 'fuel',
      amount: 20,
      description: '   ',
    });

    expect(rpc).toHaveBeenCalledWith('register_cash_expense', {
      p_collector_id: 'collector-1',
      p_business_date: '2026-12-26',
      p_category: 'fuel',
      p_amount: 20,
      p_description: undefined,
    });
  });

  it.each([
    [
      '42501',
      'Required access permission is missing',
      'AUTH_UNAUTHORIZED',
      'Tu rol no tiene permiso para registrar gastos operativos.',
    ],
    [
      '42501',
      'Only administrators or supervisors may register expenses',
      'AUTH_UNAUTHORIZED',
      'Solo un administrador o supervisor puede registrar gastos.',
    ],
    [
      '22023',
      'Expense must be registered for an active collector',
      'VALIDATION',
      'Selecciona un cobrador activo válido.',
    ],
    [
      '22023',
      'Future expenses are not allowed',
      'VALIDATION',
      'No se puede registrar un gasto con fecha futura.',
    ],
    [
      '22023',
      'Operation id was already used for a different expense',
      'VALIDATION',
      'Este intento ya registró otro gasto. Cierra el formulario y vuelve a abrirlo.',
    ],
    [
      'P0001',
      'Cannot register an expense once the cash closure has been validated',
      'VALIDATION',
      'No se puede registrar el gasto: el cierre de ese día ya fue validado.',
    ],
  ])(
    'translates the register-expense error %s %s',
    async (code, databaseMessage, expectedCode, expectedMessage) => {
      rpc.mockResolvedValue({ data: null, error: { code, message: databaseMessage } });

      const promise = repository.registerExpense({
        collectorId: 'collector-1',
        businessDate: '2026-12-26',
        category: 'other',
        amount: 40,
        description: '',
      });

      await expect(promise).rejects.toMatchObject({ code: expectedCode, message: expectedMessage });
    },
  );

  it('translates a rejection-reason-required error on review', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '22023', message: 'A rejection reason is required' },
    });

    const promise = repository.reviewExpense({
      expenseId: 'expense-1',
      approve: false,
      reason: '',
    });

    await expect(promise).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Ingresá el motivo del rechazo.',
    });
  });

  it('submits a cash closure and maps the resulting row', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'collector-1' } }, error: null });
    rpc.mockResolvedValue({
      data: [
        {
          closure_id: 'closure-1',
          expected_amount: 1100,
          delivered_amount: 1200,
          difference_amount: 100,
          closure_status: 'submitted',
        },
      ],
      error: null,
    });

    await expect(
      repository.submitClosure({
        businessDate: '2026-10-25',
        deliveredAmount: 1200,
        observation: 'Entregue de mas',
      }),
    ).resolves.toMatchObject({
      id: 'closure-1',
      collectorId: 'collector-1',
      expectedAmount: 1100,
      deliveredAmount: 1200,
      differenceAmount: 100,
      status: 'submitted',
    });
  });

  it('translates the observation-required error on submit', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'collector-1' } }, error: null });
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: '22023',
        message:
          'An observation is required when the delivered amount differs from the expected amount',
      },
    });

    const promise = repository.submitClosure({
      businessDate: '2026-10-25',
      deliveredAmount: 1200,
      observation: '',
    });

    await expect(promise).rejects.toMatchObject({
      message: 'Ingresá una observación: el monto entregado no coincide con el esperado.',
    });
  });

  it('validates a cash closure via RPC', async () => {
    rpc.mockResolvedValue({ data: [{}], error: null });

    await repository.validateClosure({ closureId: 'closure-1', observation: '' });

    expect(rpc).toHaveBeenCalledWith('validate_cash_closure', {
      p_closure_id: 'closure-1',
      p_observation: undefined,
    });
  });

  it('explains a negative expected cash on submit and on validation', async () => {
    const negativeExpectedCash = {
      code: '23514',
      message:
        'new row for relation "cash_closures" violates check constraint "cash_closures_expected_non_negative_chk"',
    };
    getUser.mockResolvedValue({ data: { user: { id: 'collector-1' } }, error: null });
    rpc.mockResolvedValue({ data: null, error: negativeExpectedCash });

    await expect(
      repository.submitClosure({ businessDate: '2026-12-26', deliveredAmount: 0, observation: '' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('Pide a tu supervisor que revise la apertura'),
    });
    await expect(
      repository.validateClosure({ closureId: 'closure-1', observation: '' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('Revisa que la apertura y los gastos del día'),
    });
  });

  it('translates an unauthorized validation error', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: '42501',
        message: 'Only administrators or supervisors may validate cash closures',
      },
    });

    const promise = repository.validateClosure({ closureId: 'closure-1', observation: '' });

    await expect(promise).rejects.toMatchObject({
      code: 'AUTH_UNAUTHORIZED',
      message: 'Solo un administrador o supervisor puede validar el cierre.',
    });
  });

  it('forwards p_operation_id for expense requests and translates operation-id reuse errors', async () => {
    rpc.mockResolvedValueOnce({
      data: [
        {
          expense_id: 'expense-op-1',
          collector_id: 'collector-1',
          business_date: '2026-10-25',
          category: 'fuel',
          amount: 20,
          status: 'pending',
        },
      ],
      error: null,
    });

    await repository.requestExpense({
      businessDate: '2026-10-25',
      category: 'fuel',
      amount: 20,
      description: 'Gasolina',
      operationId: 'op-expense-1',
    });

    expect(rpc).toHaveBeenCalledWith('request_cash_expense', {
      p_business_date: '2026-10-25',
      p_category: 'fuel',
      p_amount: 20,
      p_description: 'Gasolina',
      p_collector_id: undefined,
      p_operation_id: 'op-expense-1',
    });

    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '22023', message: 'Operation id was already used for a different expense' },
    });
    await expect(
      repository.requestExpense({
        businessDate: '2026-10-25',
        category: 'meals',
        amount: 20,
        description: 'Almuerzo',
        operationId: 'op-expense-1',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'Este intento ya registró otro gasto. Cerrá el formulario y volvé a abrirlo.',
    });
  });
});
