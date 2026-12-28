begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

-- Collector access hours are open at this instant.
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

insert into auth.users (id, email)
values
  ('c8000000-0000-0000-0000-000000000001', 'renewal-breakdown.collector-a@test.local'),
  ('c8000000-0000-0000-0000-000000000002', 'renewal-breakdown.collector-b@test.local'),
  ('c8000000-0000-0000-0000-000000000003', 'renewal-breakdown.admin@test.local');

insert into public.profiles (id, dni, full_name, role, active)
values
  ('c8000000-0000-0000-0000-000000000001', '47010001', 'Breakdown Collector A', 'collector', true),
  ('c8000000-0000-0000-0000-000000000002', '47020002', 'Breakdown Collector B', 'collector', true),
  ('c8000000-0000-0000-0000-000000000003', '47030003', 'Breakdown Administrator', 'admin', true);

insert into public.customers (id, document_number, full_name, address, collector_id, created_by)
values
  (
    'c8100000-0000-0000-0000-000000000001', '47120001', 'Cliente Renovado', 'Calle 1',
    'c8000000-0000-0000-0000-000000000001', 'c8000000-0000-0000-0000-000000000003'
  ),
  (
    'c8100000-0000-0000-0000-000000000002', '47230002', 'Cliente Anulado', 'Calle 2',
    'c8000000-0000-0000-0000-000000000001', 'c8000000-0000-0000-0000-000000000003'
  ),
  (
    'c8100000-0000-0000-0000-000000000003', '47340003', 'Cliente Sin Efectivo', 'Calle 3',
    'c8000000-0000-0000-0000-000000000001', 'c8000000-0000-0000-0000-000000000003'
  );

-- ------------------------------------------------------------
-- Fixtures: three loans of today, then their renewals
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'c8000000-0000-0000-0000-000000000003';

select * from public.admin_create_loan(
  'c8100000-0000-0000-0000-000000000001', 200, 20, 'daily', 4,
  current_setting('cobranzapro_test.today')::date,
  current_setting('cobranzapro_test.today')::date
);

select * from public.admin_create_loan(
  'c8100000-0000-0000-0000-000000000002', 100, 20, 'daily', 4,
  current_setting('cobranzapro_test.today')::date,
  current_setting('cobranzapro_test.today')::date
);

select * from public.admin_create_loan(
  'c8100000-0000-0000-0000-000000000003', 100, 20, 'daily', 4,
  current_setting('cobranzapro_test.today')::date,
  current_setting('cobranzapro_test.today')::date
);

reset role;

select set_config(
  'cobranzapro_test.loan_a',
  (select l.id::text from public.loans l where l.customer_id = 'c8100000-0000-0000-0000-000000000001'),
  true
);

select set_config(
  'cobranzapro_test.loan_c',
  (select l.id::text from public.loans l where l.customer_id = 'c8100000-0000-0000-0000-000000000002'),
  true
);

select set_config(
  'cobranzapro_test.loan_f',
  (select l.id::text from public.loans l where l.customer_id = 'c8100000-0000-0000-0000-000000000003'),
  true
);

set local role authenticated;
set local request.jwt.claim.sub = 'c8000000-0000-0000-0000-000000000003';

-- Loan A (240 to pay) receives 60: the renewal carries 180 and delivers 320.
select * from public.register_payment(
  current_setting('cobranzapro_test.loan_a')::uuid, 60, 'cash'
);

select * from public.renew_loan(
  current_setting('cobranzapro_test.loan_a')::uuid, 500, 20, 'daily', 5,
  current_setting('cobranzapro_test.today')::date
);

-- Loan C (120 to pay): the renewal carries 120, delivers 180 and is voided.
select * from public.renew_loan(
  current_setting('cobranzapro_test.loan_c')::uuid, 300, 20, 'daily', 5,
  current_setting('cobranzapro_test.today')::date
);

-- Loan F (120 to pay): the renewal carries all of it and delivers no cash.
select * from public.renew_loan(
  current_setting('cobranzapro_test.loan_f')::uuid, 120, 20, 'daily', 5,
  current_setting('cobranzapro_test.today')::date
);

reset role;

select set_config(
  'cobranzapro_test.loan_b',
  (select l.id::text from public.loans l where l.previous_loan_id = current_setting('cobranzapro_test.loan_a')::uuid),
  true
);

select set_config(
  'cobranzapro_test.loan_d',
  (select l.id::text from public.loans l where l.previous_loan_id = current_setting('cobranzapro_test.loan_c')::uuid),
  true
);

select set_config(
  'cobranzapro_test.loan_g',
  (select l.id::text from public.loans l where l.previous_loan_id = current_setting('cobranzapro_test.loan_f')::uuid),
  true
);

set local role authenticated;
set local request.jwt.claim.sub = 'c8000000-0000-0000-0000-000000000003';

select * from public.admin_void_loan(
  current_setting('cobranzapro_test.loan_d')::uuid,
  'Renovacion registrada por error'
);

-- ------------------------------------------------------------
-- 1. The breakdown explains the capital that did not leave the box
-- ------------------------------------------------------------

select results_eq(
  $$
    select b.loan_disbursement_amount, b.same_day_loan_void_amount, b.renewed_balance_amount
    from public.collector_cash_day_breakdown b
    where b.collector_id = 'c8000000-0000-0000-0000-000000000001'
      and b.business_date = current_setting('cobranzapro_test.today')::date
  $$,
  $$ values (900.00::numeric, 180.00::numeric, 180.00::numeric) $$,
  'Loans keep counting their cash, and the balance carried by the renewal is shown apart'
);

select results_eq(
  $$
    select
      dl.customer_name,
      dl.is_renewal,
      dl.principal_amount,
      dl.cash_amount,
      dl.renewed_balance_amount,
      dl.voided_same_day
    from public.collector_cash_day_loans dl
    where dl.collector_id = 'c8000000-0000-0000-0000-000000000001'
      and dl.business_date = current_setting('cobranzapro_test.today')::date
    order by dl.customer_name, dl.principal_amount
  $$,
  $$
    values
      ('Cliente Anulado'::text, false, 100.00::numeric, 100.00::numeric, 0.00::numeric, false),
      ('Cliente Anulado'::text, true, 300.00::numeric, 180.00::numeric, 120.00::numeric, true),
      ('Cliente Renovado'::text, false, 200.00::numeric, 200.00::numeric, 0.00::numeric, false),
      ('Cliente Renovado'::text, true, 500.00::numeric, 320.00::numeric, 180.00::numeric, false),
      ('Cliente Sin Efectivo'::text, false, 100.00::numeric, 100.00::numeric, 0.00::numeric, false)
  $$,
  'The day lists every loan that delivered cash, with its capital, carried balance and cash'
);

select results_eq(
  $$
    select
      coalesce(sum(dl.cash_amount) filter (where not dl.voided_same_day), 0),
      coalesce(sum(dl.renewed_balance_amount) filter (where not dl.voided_same_day), 0)
    from public.collector_cash_day_loans dl
    where dl.collector_id = 'c8000000-0000-0000-0000-000000000001'
      and dl.business_date = current_setting('cobranzapro_test.today')::date
  $$,
  $$
    select
      b.loan_disbursement_amount - b.same_day_loan_void_amount,
      b.renewed_balance_amount
    from public.collector_cash_day_breakdown b
    where b.collector_id = 'c8000000-0000-0000-0000-000000000001'
      and b.business_date = current_setting('cobranzapro_test.today')::date
  $$,
  'The list of loans adds up to the loans of the cash closure'
);

-- ------------------------------------------------------------
-- 2. Editing a renewal keeps the balance it carried
-- ------------------------------------------------------------

select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_b')::uuid, 600, 20, 'daily', 5,
      current_setting('cobranzapro_test.today')::date,
      'Monto de la renovacion corregido'
    )
  $$,
  'Back office corrects the principal of a renewal'
);

select results_eq(
  $$
    select l.principal_amount, l.disbursed_amount, cm.amount
    from public.loans l
    join public.cash_movements cm
      on cm.loan_id = l.id
      and cm.movement_type = 'loan_disbursement'
    where l.id = current_setting('cobranzapro_test.loan_b')::uuid
  $$,
  $$ values (600.00::numeric, 420.00::numeric, 420.00::numeric) $$,
  'A new principal only changes the cash the renewal delivered'
);

select results_eq(
  $$
    select b.loan_disbursement_amount, b.renewed_balance_amount
    from public.collector_cash_day_breakdown b
    where b.collector_id = 'c8000000-0000-0000-0000-000000000001'
      and b.business_date = current_setting('cobranzapro_test.today')::date
  $$,
  $$ values (1000.00::numeric, 180.00::numeric) $$,
  'The carried balance stays the same after the edit'
);

select throws_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_b')::uuid, 180, 20, 'daily', 5,
      current_setting('cobranzapro_test.today')::date,
      'Monto de la renovacion corregido'
    )
  $$,
  '22023',
  'Principal must be greater than the balance carried from the previous loan',
  'A renewal cannot be lowered to the balance it carried'
);

select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_b')::uuid, 600, 25, 'daily', 5,
      current_setting('cobranzapro_test.today')::date,
      'Tasa de la renovacion corregida'
    )
  $$,
  'Back office corrects the rate of a renewal'
);

select results_eq(
  $$
    select l.principal_amount, l.disbursed_amount, cm.amount
    from public.loans l
    join public.cash_movements cm
      on cm.loan_id = l.id
      and cm.movement_type = 'loan_disbursement'
    where l.id = current_setting('cobranzapro_test.loan_b')::uuid
  $$,
  $$ values (600.00::numeric, 420.00::numeric, 420.00::numeric) $$,
  'An edit that keeps the principal keeps the cash delivered'
);

select throws_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_g')::uuid, 150, 20, 'daily', 5,
      current_setting('cobranzapro_test.today')::date,
      'Monto de la renovacion corregido'
    )
  $$,
  '22023',
  'A renewal without cash disbursement cannot change its principal',
  'A renewal that delivered no cash cannot change its principal'
);

select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_g')::uuid, 120, 25, 'daily', 5,
      current_setting('cobranzapro_test.today')::date,
      'Tasa de la renovacion corregida'
    )
  $$,
  'Back office corrects the rate of a renewal that delivered no cash'
);

select is(
  (
    select l.disbursed_amount
    from public.loans l
    where l.id = current_setting('cobranzapro_test.loan_g')::uuid
  ),
  0.00::numeric(12,2),
  'A renewal that delivered no cash keeps a disbursed amount of zero'
);

-- Voiding its renewal reopened loan C, which is not a renewal.
select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.loan_c')::uuid, 150, 20, 'daily', 4,
      current_setting('cobranzapro_test.today')::date,
      'Monto del prestamo corregido'
    )
  $$,
  'Back office corrects the principal of a loan that is not a renewal'
);

select results_eq(
  $$
    select l.principal_amount, l.disbursed_amount, cm.amount
    from public.loans l
    join public.cash_movements cm
      on cm.loan_id = l.id
      and cm.movement_type = 'loan_disbursement'
    where l.id = current_setting('cobranzapro_test.loan_c')::uuid
  $$,
  $$ values (150.00::numeric, 150.00::numeric, 150.00::numeric) $$,
  'A loan that is not a renewal still delivers its whole principal'
);

-- ------------------------------------------------------------
-- 3. Access
-- ------------------------------------------------------------

set local request.jwt.claim.sub = 'c8000000-0000-0000-0000-000000000002';

select is(
  (
    select count(*)
    from public.collector_cash_day_loans dl
    where dl.business_date = current_setting('cobranzapro_test.today')::date
      and dl.collector_id = 'c8000000-0000-0000-0000-000000000001'
  ),
  0::bigint,
  'A collector cannot see the loans of another collector'
);

set local request.jwt.claim.sub = 'c8000000-0000-0000-0000-000000000001';

select is(
  (
    select count(*)
    from public.collector_cash_day_loans dl
    where dl.business_date = current_setting('cobranzapro_test.today')::date
  ),
  5::bigint,
  'A collector sees the loans of his own cash day'
);

reset role;

select ok(
  has_table_privilege('authenticated', 'public.collector_cash_day_loans', 'select')
  and not has_table_privilege('anon', 'public.collector_cash_day_loans', 'select'),
  'Only signed-in users can read the loans of a cash day'
);

select * from finish();

rollback;
