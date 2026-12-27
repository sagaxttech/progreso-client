begin;

select set_config(
  'app.test_business_timestamp',
  (((now() at time zone 'America/Lima')::date + time '12:00:00') at time zone 'America/Lima')::text,
  true
);

create extension if not exists pgtap with schema extensions;

select plan(11);

-- Idempotent cash expense requests (odd/tasks/cash-expense-allowance-idempotency.md).
-- Allowance requests were retired on 2026-12-27 (operating_expense_registration_test.sql).

select set_config(
  'cobranzapro_test.today',
  ((now() at time zone 'America/Lima')::date)::text,
  true
);

insert into auth.users (id, email) values
  ('c7000000-0000-0000-0000-000000000001', 'cash.idem.collector.a@test.local'),
  ('c7000000-0000-0000-0000-000000000002', 'cash.idem.collector.b@test.local'),
  ('c7000000-0000-0000-0000-000000000003', 'cash.idem.admin@test.local');

insert into public.profiles (id, dni, full_name, role, active, must_change_pin) values
  ('c7000000-0000-0000-0000-000000000001', '97300001', 'Cash Idem Collector A', 'collector', true, false),
  ('c7000000-0000-0000-0000-000000000002', '97300002', 'Cash Idem Collector B', 'collector', true, false),
  ('c7000000-0000-0000-0000-000000000003', '97300003', 'Cash Idem Admin', 'admin', true, false);

-- ============================================================
-- 1. Function signatures and privilege boundaries
-- ============================================================

select hasnt_function(
  'public',
  'request_cash_expense',
  array['date', 'public.cash_expense_category', 'numeric', 'text', 'uuid'],
  'The previous 5-arg request_cash_expense overload is removed'
);

select has_function(
  'public',
  'request_cash_expense',
  array['date', 'public.cash_expense_category', 'numeric', 'text', 'uuid', 'uuid'],
  'request_cash_expense accepts an optional p_operation_id'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.request_cash_expense(date,public.cash_expense_category,numeric,text,uuid,uuid)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.request_cash_expense(date,public.cash_expense_category,numeric,text,uuid,uuid)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'service_role',
    'public.request_cash_expense(date,public.cash_expense_category,numeric,text,uuid,uuid)',
    'EXECUTE'
  ),
  'Only authenticated callers may execute request_cash_expense'
);

-- ============================================================
-- 2. Cash expense idempotency
-- ============================================================

set local role authenticated;
set local request.jwt.claim.sub = 'c7000000-0000-0000-0000-000000000001';

select set_config(
  'test.expense.first',
  (
    select expense_id::text
    from public.request_cash_expense(
      current_setting('cobranzapro_test.today')::date,
      'fuel'::public.cash_expense_category,
      15.50,
      'Gasolina moto',
      null,
      'f1000000-0000-0000-0000-000000000001'
    )
  ),
  true
);

select ok(
  current_setting('test.expense.first') <> '',
  'First request_cash_expense with an operation id creates the expense'
);

select is(
  (
    select row(expense_id, collector_id, business_date, category, amount, status)::text
    from public.request_cash_expense(
      current_setting('cobranzapro_test.today')::date,
      'fuel'::public.cash_expense_category,
      15.50,
      'Otra nota en reintento',
      null,
      'f1000000-0000-0000-0000-000000000001'
    )
  ),
  row(
    current_setting('test.expense.first')::uuid,
    'c7000000-0000-0000-0000-000000000001'::uuid,
    current_setting('cobranzapro_test.today')::date,
    'fuel'::public.cash_expense_category,
    15.50::numeric(12,2),
    'pending'::public.cash_expense_status
  )::text,
  'Repeating request_cash_expense with the same operation id returns the original row even with another description'
);

select throws_ok(
  $$ select * from public.request_cash_expense(
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       25.00,
       'Otro monto',
       null,
       'f1000000-0000-0000-0000-000000000001'
     ) $$,
  '22023',
  'Operation id was already used for a different expense',
  'Reusing an expense operation id with another amount is rejected'
);

select throws_ok(
  $$ select * from public.request_cash_expense(
       current_setting('cobranzapro_test.today')::date,
       'meals'::public.cash_expense_category,
       15.50,
       'Otra categoria',
       null,
       'f1000000-0000-0000-0000-000000000001'
     ) $$,
  '22023',
  'Operation id was already used for a different expense',
  'Reusing an expense operation id with another category is rejected'
);

set local request.jwt.claim.sub = 'c7000000-0000-0000-0000-000000000002';

select throws_ok(
  $$ select * from public.request_cash_expense(
       current_setting('cobranzapro_test.today')::date,
       'fuel'::public.cash_expense_category,
       15.50,
       'Otro cobrador',
       null,
       'f1000000-0000-0000-0000-000000000001'
     ) $$,
  '22023',
  'Operation id was already used for a different expense',
  'Another collector cannot reuse an expense operation id'
);

set local request.jwt.claim.sub = 'c7000000-0000-0000-0000-000000000001';

select isnt(
  (
    select expense_id::text
    from public.request_cash_expense(
      current_setting('cobranzapro_test.today')::date,
      'fuel'::public.cash_expense_category,
      15.50,
      'Segundo gasto intencional',
      null,
      'f1000000-0000-0000-0000-000000000002'
    )
  ),
  current_setting('test.expense.first'),
  'A distinct operation id with the same data creates a second expense'
);

select lives_ok(
  $$ select count(*) from (
       select * from public.request_cash_expense(
         current_setting('cobranzapro_test.today')::date,
         'tolls'::public.cash_expense_category,
         5.00,
         'Sin id 1'
       )
       union all
       select * from public.request_cash_expense(
         current_setting('cobranzapro_test.today')::date,
         'tolls'::public.cash_expense_category,
         5.00,
         'Sin id 2'
       )
     ) as unkeyed_expenses $$,
  'Calls to request_cash_expense without an operation id remain backward-compatible'
);

reset role;

select is(
  (
    select array[
      count(*),
      count(*) filter (where operation_id is null)
    ]
    from public.cash_expenses
    where collector_id = 'c7000000-0000-0000-0000-000000000001'
  ),
  array[4::bigint, 2::bigint],
  'Rejected and repeated expense calls left no extra rows: two keyed and two unkeyed'
);

select * from finish();

rollback;
