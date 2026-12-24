begin;

create extension if not exists pgtap with schema extensions;

select plan(11);

select set_config(
  'app.test_business_timestamp',
  (
    (
      (now() at time zone 'America/Lima')::date + time '12:00:00'
    ) at time zone 'America/Lima'
  )::text,
  true
);

-- current_date may be another day in the server's timezone: the rules use Lima.
select set_config(
  'cobranzapro_test.today',
  ((now() at time zone 'America/Lima')::date)::text,
  true
);

-- The latest Sunday on or before today, so back office can use it without
-- hitting the future date check.
select set_config(
  'cobranzapro_test.sunday',
  (
    current_setting('cobranzapro_test.today')::date
      - (extract(isodow from current_setting('cobranzapro_test.today')::date)::integer % 7)
  )::text,
  true
);

-- Fixtures may start today, even when today is a Sunday.
select set_config('app.test_allow_sunday_loan_start', 'on', true);

insert into auth.users (id, email)
values
  ('b6000000-0000-0000-0000-000000000001', 'sunday.collector@test.local'),
  ('b6000000-0000-0000-0000-000000000002', 'sunday.admin@test.local');

insert into public.profiles (id, dni, full_name, role, active)
values
  ('b6000000-0000-0000-0000-000000000001', '45300001', 'Sunday Collector', 'collector', true),
  ('b6000000-0000-0000-0000-000000000002', '45300002', 'Sunday Administrator', 'admin', true);

insert into public.customers (id, document_number, full_name, address, collector_id, created_by)
values
  (
    'b6100000-0000-0000-0000-000000000001', '47310001', 'Cliente Sabado', 'Calle 1',
    'b6000000-0000-0000-0000-000000000001', 'b6000000-0000-0000-0000-000000000002'
  ),
  (
    'b6100000-0000-0000-0000-000000000002', '47320002', 'Cliente Cobrador', 'Calle 2',
    'b6000000-0000-0000-0000-000000000001', 'b6000000-0000-0000-0000-000000000002'
  ),
  (
    'b6100000-0000-0000-0000-000000000003', '47330003', 'Cliente Renovacion', 'Calle 3',
    'b6000000-0000-0000-0000-000000000001', 'b6000000-0000-0000-0000-000000000002'
  ),
  (
    'b6100000-0000-0000-0000-000000000004', '47340004', 'Cliente Prueba Interna', 'Calle 4',
    'b6000000-0000-0000-0000-000000000001', 'b6000000-0000-0000-0000-000000000002'
  );

-- A weekly loan of today has nothing due yet, so the collector may renew it.
set local role authenticated;
set local request.jwt.claim.sub = 'b6000000-0000-0000-0000-000000000002';

select * from public.admin_create_loan(
  'b6100000-0000-0000-0000-000000000003', 100, 10, 'weekly', 4,
  current_setting('cobranzapro_test.today')::date,
  current_setting('cobranzapro_test.today')::date
);

reset role;

select set_config(
  'cobranzapro_test.renewable_loan',
  (
    select l.id::text
    from public.loans l
    where l.customer_id = 'b6100000-0000-0000-0000-000000000003'
  ),
  true
);

select set_config('app.test_allow_sunday_loan_start', 'off', true);

-- ------------------------------------------------------------
-- 1. Back office
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'b6000000-0000-0000-0000-000000000002';

select throws_ok(
  $$
    select * from public.admin_create_loan(
      'b6100000-0000-0000-0000-000000000001', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.sunday')::date,
      current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'An administrator cannot register a loan that starts on a Sunday'
);

select lives_ok(
  $$
    select * from public.admin_create_loan(
      'b6100000-0000-0000-0000-000000000001', 100, 10, 'weekly', 3,
      current_setting('cobranzapro_test.sunday')::date - 1,
      current_setting('cobranzapro_test.sunday')::date - 1
    )
  $$,
  'A loan can start on a Saturday'
);

reset role;

select set_config(
  'cobranzapro_test.saturday_loan',
  (
    select l.id::text
    from public.loans l
    where l.customer_id = 'b6100000-0000-0000-0000-000000000001'
  ),
  true
);

set local role authenticated;
set local request.jwt.claim.sub = 'b6000000-0000-0000-0000-000000000002';

select throws_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.saturday_loan')::uuid, 100, 10, 'weekly', 3,
      current_setting('cobranzapro_test.sunday')::date, 'Move the loan to Sunday'
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'An edit cannot move a loan''s start date to a Sunday'
);

select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.saturday_loan')::uuid, 100, 10, 'weekly', 3,
      current_setting('cobranzapro_test.sunday')::date - 6, 'Move the loan to Monday'
    )
  $$,
  'An edit can move a loan''s start date to a Monday'
);

select throws_ok(
  $$
    select * from public.renew_loan(
      current_setting('cobranzapro_test.renewable_loan')::uuid, 200, 10, 'weekly', 4,
      current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'An administrator cannot renew a loan into one that starts on a Sunday'
);

-- ------------------------------------------------------------
-- 2. Collectors: the Sunday check runs before "only today", so the
-- message is the same on any day
-- ------------------------------------------------------------

set local request.jwt.claim.sub = 'b6000000-0000-0000-0000-000000000001';

select throws_ok(
  $$
    select * from public.collector_create_customer_loan(
      '47350005', 'Cliente Nuevo Domingo', null, 'Calle 5', null,
      100, 10, 'daily', 3, current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'A collector cannot register a new customer''s loan on a Sunday'
);

select throws_ok(
  $$
    select * from public.collector_create_loan(
      'b6100000-0000-0000-0000-000000000002', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'A collector cannot register a loan on a Sunday for an existing customer'
);

select throws_ok(
  $$
    select * from public.renew_loan(
      current_setting('cobranzapro_test.renewable_loan')::uuid, 200, 10, 'weekly', 4,
      current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  '22023',
  'Loan start date cannot be a Sunday',
  'A collector cannot renew a loan on a Sunday'
);

reset role;

-- ------------------------------------------------------------
-- 3. The test switch the other suites rely on
-- ------------------------------------------------------------

select set_config('app.test_allow_sunday_loan_start', 'on', true);

set local role authenticated;
set local request.jwt.claim.sub = 'b6000000-0000-0000-0000-000000000002';

select lives_ok(
  $$
    select * from public.admin_create_loan(
      'b6100000-0000-0000-0000-000000000004', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.sunday')::date,
      current_setting('cobranzapro_test.sunday')::date
    )
  $$,
  'The postgres test session can still date a fixture on a Sunday'
);

reset role;

-- ------------------------------------------------------------
-- 4. The switch never reaches API clients
-- ------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'private.loan_start_on_sunday_allowed()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.loan_start_on_sunday_allowed()', 'EXECUTE'),
  'API roles cannot call the Sunday test switch'
);

select ok(
  pg_get_functiondef('private.loan_start_on_sunday_allowed()'::regprocedure)
    like '%session_user = ''postgres''%',
  'The Sunday test switch only works for the postgres session'
);

select * from finish();

rollback;
