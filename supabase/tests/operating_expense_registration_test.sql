begin;

select set_config(
  'app.test_business_timestamp',
  (((now() at time zone 'America/Lima')::date + time '12:00:00') at time zone 'America/Lima')::text,
  true
);

create extension if not exists pgtap with schema extensions;

select plan(37);

-- Viáticos are operating expenses (20261227011500_operating_expenses_replace_allowances.sql):
-- back office registers approved expenses directly, the allowance RPCs are retired and the
-- existing allowances are converted into expenses that lower the expected cash.

select set_config(
  'cobranzapro_test.today',
  ((now() at time zone 'America/Lima')::date)::text,
  true
);

insert into auth.users (id, email) values
  ('c8100000-0000-0000-0000-000000000001', 'opex.admin@test.local'),
  ('c8100000-0000-0000-0000-000000000002', 'opex.supervisor@test.local'),
  ('c8100000-0000-0000-0000-000000000003', 'opex.collector.a@test.local'),
  ('c8100000-0000-0000-0000-000000000004', 'opex.collector.inactive@test.local'),
  ('c8100000-0000-0000-0000-000000000005', 'opex.collector.validated@test.local'),
  ('c8100000-0000-0000-0000-000000000006', 'opex.collector.legacy@test.local');

insert into public.profiles (id, dni, full_name, role, active, must_change_pin) values
  ('c8100000-0000-0000-0000-000000000001', '97400001', 'Opex Admin', 'admin', true, false),
  ('c8100000-0000-0000-0000-000000000002', '97400002', 'Opex Supervisor', 'supervisor', true, false),
  ('c8100000-0000-0000-0000-000000000003', '97400003', 'Opex Collector A', 'collector', true, false),
  ('c8100000-0000-0000-0000-000000000004', '97400004', 'Opex Collector Inactive', 'collector', false, false),
  ('c8100000-0000-0000-0000-000000000005', '97400005', 'Opex Collector Validated', 'collector', true, false),
  ('c8100000-0000-0000-0000-000000000006', '97400006', 'Opex Collector Legacy', 'collector', true, false);

-- Collector A starts the day with S/ 200.
insert into public.cash_movements (
  collector_id, direction, movement_type, amount, payment_method, business_date, created_by
)
values (
  'c8100000-0000-0000-0000-000000000003', 'inflow', 'opening_float', 200, 'cash',
  current_setting('cobranzapro_test.today')::date, 'c8100000-0000-0000-0000-000000000001'
);

-- Collector "Validated" has today's closure already validated.
insert into public.cash_closures (
  collector_id, business_date, expected_amount, delivered_amount, status,
  submitted_at, validated_at, validated_by, created_by
)
values (
  'c8100000-0000-0000-0000-000000000005', current_setting('cobranzapro_test.today')::date,
  0, 0, 'validated', now(), now(),
  'c8100000-0000-0000-0000-000000000001', 'c8100000-0000-0000-0000-000000000005'
);

-- ============================================================
-- 1. Privileges
-- ============================================================

select ok(
  not has_function_privilege(
    'authenticated',
    'public.request_cash_allowance(date,numeric,text,uuid)',
    'EXECUTE'
  ),
  'Collectors can no longer request allowances'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'public.review_cash_allowance_request(uuid,boolean,text)',
    'EXECUTE'
  ),
  'Back office can no longer approve allowances'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.register_cash_expense(uuid,date,public.cash_expense_category,numeric,text,uuid)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.register_cash_expense(uuid,date,public.cash_expense_category,numeric,text,uuid)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'service_role',
    'public.register_cash_expense(uuid,date,public.cash_expense_category,numeric,text,uuid)',
    'EXECUTE'
  ),
  'Only authenticated callers may execute register_cash_expense'
);

select ok(
  (
    select p.prosrc ~ 'private\.require_back_office_permission\(''cash_closure\.validate''\)'
    from pg_proc p
    where p.oid = to_regprocedure(
      'public.register_cash_expense(uuid,date,public.cash_expense_category,numeric,text,uuid)'
    )
  ),
  'register_cash_expense requires the cash_closure.validate permission'
);

-- ============================================================
-- 2. Back office registers an expense
-- ============================================================

set local role authenticated;
set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000001';

select
  set_config('test.expense.admin', r.expense_id::text, true),
  set_config('test.expense.expected', r.expected_cash::text, true)
from public.register_cash_expense(
  'c8100000-0000-0000-0000-000000000003',
  current_setting('cobranzapro_test.today')::date,
  'fuel'::public.cash_expense_category,
  12.50,
  '  Gasolina  ',
  'c8300000-0000-0000-0000-000000000001'
) r;

select ok(
  current_setting('test.expense.admin') <> '',
  'An administrator registers an expense for a collector'
);

select results_eq(
  $$
    select collector_id, business_date, category, amount, description, status,
           requested_by, reviewed_by, reviewed_at is not null, cash_movement_id is not null
    from public.cash_expenses
    where id = current_setting('test.expense.admin')::uuid
  $$,
  $$
    values (
      'c8100000-0000-0000-0000-000000000003'::uuid,
      current_setting('cobranzapro_test.today')::date,
      'fuel'::public.cash_expense_category,
      12.50::numeric,
      'Gasolina'::text,
      'approved'::public.cash_expense_status,
      'c8100000-0000-0000-0000-000000000001'::uuid,
      'c8100000-0000-0000-0000-000000000001'::uuid,
      true,
      true
    )
  $$,
  'The expense is approved at once and records who registered it'
);

select results_eq(
  $$
    select cm.direction, cm.movement_type, cm.amount, cm.payment_method, cm.business_date,
           cm.notes, cm.created_by
    from public.cash_movements cm
    join public.cash_expenses ce on ce.cash_movement_id = cm.id
    where ce.id = current_setting('test.expense.admin')::uuid
  $$,
  $$
    values (
      'outflow'::public.cash_direction,
      'operating_expense'::text,
      12.50::numeric,
      'cash'::text,
      current_setting('cobranzapro_test.today')::date,
      'Gasolina'::text,
      'c8100000-0000-0000-0000-000000000001'::uuid
    )
  $$,
  'The expense creates a cash operating_expense outflow on its day'
);

select is(
  current_setting('test.expense.expected')::numeric,
  187.50::numeric,
  'The expense lowers the expected cash (200 opening - 12.50 expense)'
);

select is(
  (
    select row(expense_id, status)::text
    from public.register_cash_expense(
      'c8100000-0000-0000-0000-000000000003',
      current_setting('cobranzapro_test.today')::date,
      'fuel'::public.cash_expense_category,
      12.50,
      'Otra nota en reintento',
      'c8300000-0000-0000-0000-000000000001'
    )
  ),
  row(
    current_setting('test.expense.admin')::uuid,
    'approved'::public.cash_expense_status
  )::text,
  'Repeating register_cash_expense with the same operation id returns the original expense'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       20.00,
       'Otro monto',
       'c8300000-0000-0000-0000-000000000001'
     ) $$,
  '22023',
  'Operation id was already used for a different expense',
  'Reusing an operation id with another amount is rejected'
);

set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000003';

select set_config(
  'test.expense.requested',
  (
    select expense_id::text
    from public.request_cash_expense(
      current_setting('cobranzapro_test.today')::date,
      'meals'::public.cash_expense_category,
      8.00,
      'Almuerzo',
      null,
      'c8300000-0000-0000-0000-000000000002'
    )
  ),
  true
);

set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000001';

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'meals'::public.cash_expense_category,
       8.00,
       'Almuerzo',
       'c8300000-0000-0000-0000-000000000002'
     ) $$,
  '22023',
  'Operation id was already used for a different expense',
  'A collector request and a back-office registration share the operation id space'
);

select is(
  (
    select array[
      count(*),
      count(*) filter (where status = 'approved'),
      count(*) filter (where status = 'pending')
    ]
    from public.cash_expenses
    where collector_id = 'c8100000-0000-0000-0000-000000000003'
  ),
  array[2::bigint, 1::bigint, 1::bigint],
  'Retries left one registered expense and the collector request untouched'
);

set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000002';

select lives_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date - 1,
       'meals'::public.cash_expense_category,
       6.00
     ) $$,
  'A supervisor registers an expense of a previous day'
);

select results_eq(
  $$
    select ce.description, cm.notes, ce.reviewed_by, cm.business_date
    from public.cash_expenses ce
    join public.cash_movements cm on cm.id = ce.cash_movement_id
    where ce.collector_id = 'c8100000-0000-0000-0000-000000000003'
      and ce.business_date = current_setting('cobranzapro_test.today')::date - 1
  $$,
  $$
    values (
      null::text,
      'meals'::text,
      'c8100000-0000-0000-0000-000000000002'::uuid,
      current_setting('cobranzapro_test.today')::date - 1
    )
  $$,
  'A backdated expense is booked on its own day; the category names a movement without description'
);

set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000003';

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       5.00
     ) $$,
  '42501',
  'Only administrators or supervisors may register expenses',
  'A collector cannot register an approved expense'
);

set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000001';

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000004',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       5.00
     ) $$,
  '22023',
  'Expense must be registered for an active collector',
  'An inactive collector cannot receive an expense'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000002',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       5.00
     ) $$,
  '22023',
  'Expense must be registered for an active collector',
  'An expense must belong to a collector'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date + 1,
       'fuel'::public.cash_expense_category,
       5.00
     ) $$,
  '22023',
  'Future expenses are not allowed',
  'An expense cannot be dated in the future'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       0
     ) $$,
  '22023',
  'Expense amount must be greater than zero',
  'An expense must have a positive amount'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       3.335
     ) $$,
  '22023',
  'Expense amount may contain at most two decimals',
  'An expense amount is limited to cents'
);

select throws_ok(
  $$ select * from public.register_cash_expense(
       'c8100000-0000-0000-0000-000000000005',
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       5.00
     ) $$,
  '22023',
  'Cannot register an expense once the cash closure has been validated',
  'A validated cash day does not accept new expenses'
);

reset role;

-- ============================================================
-- 3. Existing allowances become operating expenses
-- ============================================================

-- Approved allowance on an open day (inflow, as review_cash_allowance_request booked it).
insert into public.cash_movements (
  id, collector_id, direction, movement_type, amount, business_date, notes, created_by
)
values (
  'c8200000-0000-0000-0000-000000000001', 'c8100000-0000-0000-0000-000000000006',
  'inflow', 'allowance', 40, current_setting('cobranzapro_test.today')::date - 3,
  'Movilidad', 'c8100000-0000-0000-0000-000000000001'
);

-- Approved allowance on a day validated afterwards.
insert into public.cash_movements (
  id, collector_id, direction, movement_type, amount, business_date, notes, created_by
)
values (
  'c8200000-0000-0000-0000-000000000003', 'c8100000-0000-0000-0000-000000000006',
  'inflow', 'allowance', 30, current_setting('cobranzapro_test.today')::date - 4,
  'Peaje', 'c8100000-0000-0000-0000-000000000001'
);

insert into public.cash_allowance_requests (
  id, collector_id, business_date, amount, notes, status, cash_movement_id,
  requested_by, reviewed_by, reviewed_at, rejection_reason, created_at
)
values
  (
    'c8200000-0000-0000-0000-000000000011', 'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 3, 40, ' Movilidad ', 'approved',
    'c8200000-0000-0000-0000-000000000001', 'c8100000-0000-0000-0000-000000000006',
    'c8100000-0000-0000-0000-000000000001', now() - interval '1 day', null,
    now() - interval '2 days'
  ),
  (
    'c8200000-0000-0000-0000-000000000012', 'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 2, 7, 'Lavada de moto', 'pending',
    null, 'c8100000-0000-0000-0000-000000000006', null, null, null, now() - interval '1 day'
  ),
  (
    'c8200000-0000-0000-0000-000000000013', 'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 4, 30, 'Peaje', 'approved',
    'c8200000-0000-0000-0000-000000000003', 'c8100000-0000-0000-0000-000000000006',
    'c8100000-0000-0000-0000-000000000001', now() - interval '3 days', null,
    now() - interval '4 days'
  ),
  (
    'c8200000-0000-0000-0000-000000000014', 'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 5, 9, 'Sin sustento', 'rejected',
    null, 'c8100000-0000-0000-0000-000000000006', 'c8100000-0000-0000-0000-000000000001',
    now() - interval '4 days', 'No corresponde', now() - interval '5 days'
  );

insert into public.cash_closures (
  collector_id, business_date, expected_amount, delivered_amount, status,
  submitted_at, validated_at, validated_by, created_by
)
values (
  'c8100000-0000-0000-0000-000000000006', current_setting('cobranzapro_test.today')::date - 4,
  30, 30, 'validated', now(), now(),
  'c8100000-0000-0000-0000-000000000001', 'c8100000-0000-0000-0000-000000000006'
);

select is(
  private.collector_expected_cash(
    'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 3
  ),
  40.00::numeric,
  'Before the conversion an approved allowance raises the expected cash'
);

select is(
  private.convert_allowances_to_operating_expenses(),
  2,
  'The approved and the pending allowance of open days are converted'
);

select results_eq(
  $$
    select direction, movement_type, payment_method, amount
    from public.cash_movements
    where id = 'c8200000-0000-0000-0000-000000000001'
  $$,
  $$ values ('outflow'::public.cash_direction, 'operating_expense'::text, 'cash'::text, 40.00::numeric) $$,
  'The allowance inflow becomes a cash operating_expense outflow'
);

select is(
  private.collector_expected_cash(
    'c8100000-0000-0000-0000-000000000006',
    current_setting('cobranzapro_test.today')::date - 3
  ),
  -40.00::numeric,
  'After the conversion the viático lowers the expected cash'
);

select results_eq(
  $$
    select ce.category, ce.amount, ce.description, ce.status, ce.cash_movement_id,
           ce.requested_by, ce.reviewed_by,
           ce.reviewed_at = ar.reviewed_at, ce.created_at = ar.created_at
    from public.cash_expenses ce
    join public.cash_allowance_requests ar on ar.id = ce.converted_from_allowance_request_id
    where ar.id = 'c8200000-0000-0000-0000-000000000011'
  $$,
  $$
    values (
      'other'::public.cash_expense_category,
      40.00::numeric,
      'Movilidad'::text,
      'approved'::public.cash_expense_status,
      'c8200000-0000-0000-0000-000000000001'::uuid,
      'c8100000-0000-0000-0000-000000000006'::uuid,
      'c8100000-0000-0000-0000-000000000001'::uuid,
      true,
      true
    )
  $$,
  'An approved allowance becomes an approved expense that keeps its authors and dates'
);

select results_eq(
  $$
    select ce.category, ce.amount, ce.description, ce.status, ce.cash_movement_id,
           ce.requested_by, ce.reviewed_by
    from public.cash_expenses ce
    where ce.converted_from_allowance_request_id = 'c8200000-0000-0000-0000-000000000012'
  $$,
  $$
    values (
      'other'::public.cash_expense_category,
      7.00::numeric,
      'Lavada de moto'::text,
      'pending'::public.cash_expense_status,
      null::uuid,
      'c8100000-0000-0000-0000-000000000006'::uuid,
      null::uuid
    )
  $$,
  'A pending allowance becomes a pending expense for review'
);

select is(
  (
    select movement_type || ':' || direction::text
    from public.cash_movements
    where id = 'c8200000-0000-0000-0000-000000000003'
  ),
  'allowance:inflow',
  'An allowance on a validated day is left untouched'
);

select ok(
  not exists (
    select 1
    from public.cash_expenses
    where converted_from_allowance_request_id in (
      'c8200000-0000-0000-0000-000000000013',
      'c8200000-0000-0000-0000-000000000014'
    )
  ),
  'Allowances on validated days and rejected allowances get no expense'
);

select is(
  (
    select reason
    from private.audit_log
    where table_name = 'cash_movements'
      and row_id = 'c8200000-0000-0000-0000-000000000001'
    order by id desc
    limit 1
  ),
  'Allowance converted to operating expense',
  'The converted movement is audited with its reason'
);

select is(
  private.convert_allowances_to_operating_expenses(),
  0,
  'Running the conversion again converts nothing'
);

set local role authenticated;
set local request.jwt.claim.sub = 'c8100000-0000-0000-0000-000000000001';

select lives_ok(
  $$ select * from public.review_cash_expense(
       (
         select id from public.cash_expenses
         where converted_from_allowance_request_id = 'c8200000-0000-0000-0000-000000000012'
       ),
       true,
       null
     ) $$,
  'A converted pending expense is approved like any other expense'
);

select results_eq(
  $$
    select allowance_amount, operating_expense_amount
    from public.collector_cash_day_breakdown
    where collector_id = 'c8100000-0000-0000-0000-000000000006'
      and business_date = current_setting('cobranzapro_test.today')::date - 2
  $$,
  $$ values (0.00::numeric, 7.00::numeric) $$,
  'The approved converted expense is an operating expense of its day, not a viático'
);

select results_eq(
  $$
    select category, expense_count, spent_amount
    from public.admin_analytics_expense_categories(
      current_setting('cobranzapro_test.today')::date - 5,
      current_setting('cobranzapro_test.today')::date,
      'c8100000-0000-0000-0000-000000000006'
    )
  $$,
  $$ values ('other'::public.cash_expense_category, 2, 47.00::numeric) $$,
  'Analíticas counts the converted viáticos as operating expenses'
);

select is(
  (
    select array_agg(e.action order by e.action)
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 6,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.entity_id in (
      'c8200000-0000-0000-0000-000000000011',
      (
        select id from public.cash_expenses
        where converted_from_allowance_request_id = 'c8200000-0000-0000-0000-000000000011'
      )
    )
  ),
  array['allowance_approved', 'allowance_requested']::text[],
  'Auditoría lists a converted viático once, not again as an expense'
);

select is(
  (
    select array_agg(e.action order by e.action)
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 6,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.entity_id in (
      'c8200000-0000-0000-0000-000000000012',
      (
        select id from public.cash_expenses
        where converted_from_allowance_request_id = 'c8200000-0000-0000-0000-000000000012'
      )
    )
  ),
  array['allowance_requested', 'expense_approved']::text[],
  'Auditoría shows the later approval of a converted pending viático'
);

select is(
  (
    select array_agg(e.action || ':' || e.actor_id::text order by e.action)
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 6,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.entity_id = current_setting('test.expense.admin')::uuid
  ),
  array[
    'expense_approved:c8100000-0000-0000-0000-000000000001',
    'expense_requested:c8100000-0000-0000-0000-000000000001'
  ]::text[],
  'Auditoría shows a registered expense as requested and approved by back office'
);

reset role;

select * from finish();

rollback;
