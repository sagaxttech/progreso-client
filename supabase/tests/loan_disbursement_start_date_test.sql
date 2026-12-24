begin;

create extension if not exists pgtap with schema extensions;

select plan(23);

-- Loans here are dated relative to today and may fall on a Sunday; the Sunday
-- rule has its own test (loan_sunday_start_test.sql).
select set_config('app.test_allow_sunday_loan_start', 'on', true);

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
  ('b5000000-0000-0000-0000-000000000001', 'start-date.collector@test.local'),
  ('b5000000-0000-0000-0000-000000000002', 'start-date.admin@test.local');

insert into public.profiles (id, dni, full_name, role, active)
values
  ('b5000000-0000-0000-0000-000000000001', '45100001', 'Start Date Collector', 'collector', true),
  ('b5000000-0000-0000-0000-000000000002', '45100002', 'Start Date Administrator', 'admin', true);

insert into public.customers (id, document_number, full_name, address, collector_id, created_by)
values
  (
    'b5100000-0000-0000-0000-000000000001', '46210001', 'Cliente Prestamo Atrasado', 'Calle 1',
    'b5000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-000000000002'
  ),
  (
    'b5100000-0000-0000-0000-000000000003', '46430003', 'Cliente Sin Prestamo', 'Calle 3',
    'b5000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-000000000002'
  ),
  (
    'b5100000-0000-0000-0000-000000000005', '46650005', 'Cliente Carga Historica', 'Calle 5',
    'b5000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-000000000002'
  ),
  (
    'b5100000-0000-0000-0000-000000000006', '46760006', 'Cliente Prestamo Anulado', 'Calle 6',
    'b5000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-000000000002'
  ),
  (
    'b5100000-0000-0000-0000-000000000007', '46870007', 'Cliente Dia Validado', 'Calle 7',
    'b5000000-0000-0000-0000-000000000001', 'b5000000-0000-0000-0000-000000000002'
  );

-- ------------------------------------------------------------
-- 1. Back office books a loan of an earlier day on that day
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000002';

select lives_ok(
  $$
    select * from public.admin_create_loan(
      'b5100000-0000-0000-0000-000000000001', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 3,
      current_setting('cobranzapro_test.today')::date - 3
    )
  $$,
  'An administrator registers a loan delivered three days ago'
);

select throws_ok(
  $$
    select * from public.admin_create_loan(
      'b5100000-0000-0000-0000-000000000003', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date + 1,
      current_setting('cobranzapro_test.today')::date + 1
    )
  $$,
  '22023',
  'Loan start date cannot be in the future',
  'A loan cannot start after today'
);

reset role;

select set_config(
  'cobranzapro_test.backdated_loan',
  (
    select l.id::text
    from public.loans l
    where l.customer_id = 'b5100000-0000-0000-0000-000000000001'
  ),
  true
);

select is(
  (
    select cm.business_date
    from public.cash_movements cm
    where cm.loan_id = current_setting('cobranzapro_test.backdated_loan')::uuid
      and cm.movement_type = 'loan_disbursement'
  ),
  current_setting('cobranzapro_test.today')::date - 3,
  'The disbursement belongs to the cash day of the loan start date'
);

-- ------------------------------------------------------------
-- 2. Collectors only register loans dated today
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000001';

select throws_ok(
  $$
    select * from public.collector_create_customer_loan(
      '46980008', 'Cliente Fecha Pasada', null, 'Calle 8', null,
      100, 10, 'daily', 3, current_setting('cobranzapro_test.today')::date - 1
    )
  $$,
  '22023',
  'Collectors can only register loans dated today',
  'A collector cannot register a new customer''s loan dated yesterday'
);

select throws_ok(
  $$
    select * from public.collector_create_loan(
      'b5100000-0000-0000-0000-000000000003', 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 1
    )
  $$,
  '22023',
  'Collectors can only register loans dated today',
  'A collector cannot register a loan dated yesterday for an existing customer'
);

select lives_ok(
  $$
    select * from public.collector_create_customer_loan(
      '46320002', 'Cliente Inicio Hoy', null, 'Calle 2', null,
      100, 10, 'daily', 3, current_setting('cobranzapro_test.today')::date
    )
  $$,
  'A collector registers a loan dated today'
);

reset role;

select set_config(
  'cobranzapro_test.today_loan',
  (
    select l.id::text
    from public.loans l
    join public.customers c on c.id = l.customer_id
    where c.document_number = '46320002'
  ),
  true
);

select is(
  (
    select cm.business_date
    from public.cash_movements cm
    where cm.loan_id = current_setting('cobranzapro_test.today_loan')::uuid
      and cm.movement_type = 'loan_disbursement'
  ),
  current_setting('cobranzapro_test.today')::date,
  'A loan dated today is disbursed in today''s cash day'
);

set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000001';

select throws_ok(
  $$
    select * from public.renew_loan(
      current_setting('cobranzapro_test.today_loan')::uuid, 200, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 1
    )
  $$,
  '22023',
  'Collectors can only register loans dated today',
  'A collector cannot renew a loan with yesterday''s date'
);

select lives_ok(
  $$
    select * from public.renew_loan(
      current_setting('cobranzapro_test.today_loan')::uuid, 200, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date
    )
  $$,
  'A collector renews a loan dated today'
);

reset role;

select results_eq(
  $$
    select cm.amount, cm.business_date
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where l.previous_loan_id = current_setting('cobranzapro_test.today_loan')::uuid
      and cm.movement_type = 'loan_disbursement'
  $$,
  $$ values (90.00::numeric, current_setting('cobranzapro_test.today')::date) $$,
  'The renewal disburses only the new cash, in the cash day of its start date'
);

-- ------------------------------------------------------------
-- 3. A new start date takes the disbursement with it
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000002';

select lives_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.backdated_loan')::uuid, 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 2,
      'Fecha del prestamo corregida'
    )
  $$,
  'An administrator corrects the start date of a loan'
);

select throws_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.backdated_loan')::uuid, 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date + 1,
      'Fecha del prestamo corregida'
    )
  $$,
  '22023',
  'Loan start date cannot be in the future',
  'An edit cannot move the start date after today'
);

reset role;

select is(
  (
    select cm.business_date
    from public.cash_movements cm
    where cm.loan_id = current_setting('cobranzapro_test.backdated_loan')::uuid
      and cm.movement_type = 'loan_disbursement'
  ),
  current_setting('cobranzapro_test.today')::date - 2,
  'The disbursement moves to the cash day of the new start date'
);

select is(
  (
    select count(*)
    from private.audit_log al
    join public.cash_movements cm on cm.id = al.row_id
    where al.table_name = 'cash_movements'
      and cm.loan_id = current_setting('cobranzapro_test.backdated_loan')::uuid
      and al.reason = 'Fecha del prestamo corregida'
      and (al.old_data ->> 'business_date')::date = current_setting('cobranzapro_test.today')::date - 3
      and (al.new_data ->> 'business_date')::date = current_setting('cobranzapro_test.today')::date - 2
  ),
  1::bigint,
  'Auditoria keeps the previous cash day of the disbursement and the reason of the edit'
);

-- ------------------------------------------------------------
-- 4. Existing disbursements booked on the registration day
-- ------------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000002';

select * from public.admin_create_loan(
  'b5100000-0000-0000-0000-000000000005', 100, 10, 'daily', 3,
  current_setting('cobranzapro_test.today')::date - 6,
  current_setting('cobranzapro_test.today')::date - 6
);

select * from public.admin_create_loan(
  'b5100000-0000-0000-0000-000000000006', 50, 10, 'daily', 3,
  current_setting('cobranzapro_test.today')::date - 8,
  current_setting('cobranzapro_test.today')::date - 8
);

select * from public.admin_create_loan(
  'b5100000-0000-0000-0000-000000000007', 70, 10, 'daily', 3,
  current_setting('cobranzapro_test.today')::date - 5,
  current_setting('cobranzapro_test.today')::date - 5
);

select * from public.admin_void_loan(
  (select l.id from public.loans l where l.customer_id = 'b5100000-0000-0000-0000-000000000006'),
  'Prestamo registrado por error'
);

reset role;

-- Before this rule every disbursement went to the day it was registered,
-- and a voided loan gave its cash back on that same day.
select set_config('app.audit_reason', 'Test fixture: legacy registration day', true);

update public.cash_movements cm
set business_date = case
  when l.customer_id = 'b5100000-0000-0000-0000-000000000005'
    then current_setting('cobranzapro_test.today')::date
  else current_setting('cobranzapro_test.today')::date - 1
end
from public.loans l
where l.id = cm.loan_id
  and l.customer_id in (
    'b5100000-0000-0000-0000-000000000005',
    'b5100000-0000-0000-0000-000000000006',
    'b5100000-0000-0000-0000-000000000007'
  )
  and cm.movement_type in ('loan_disbursement', 'loan_void');

select set_config('app.audit_reason', '', true);

-- The start day of the third loan is then validated, with nothing in it.
set local role authenticated;
set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000001';

select * from public.submit_cash_closure(
  current_setting('cobranzapro_test.today')::date - 5,
  0,
  null
);

set local request.jwt.claim.sub = 'b5000000-0000-0000-0000-000000000002';

select * from public.validate_cash_closure(
  (
    select cc.id
    from public.cash_closures cc
    where cc.collector_id = 'b5000000-0000-0000-0000-000000000001'
      and cc.business_date = current_setting('cobranzapro_test.today')::date - 5
  ),
  null
);

select throws_ok(
  $$
    select * from public.admin_update_loan(
      current_setting('cobranzapro_test.backdated_loan')::uuid, 100, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 5,
      'Fecha del prestamo corregida'
    )
  $$,
  '22023',
  'Cannot register cash movements once the cash closure has been validated',
  'A disbursement cannot move into a validated cash day'
);

select lives_ok(
  $$
    select * from public.renew_loan(
      current_setting('cobranzapro_test.backdated_loan')::uuid, 150, 10, 'daily', 3,
      current_setting('cobranzapro_test.today')::date - 1
    )
  $$,
  'Back office renews a loan on the day it actually happened'
);

reset role;

select results_eq(
  $$
    select cm.amount, cm.business_date
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where l.previous_loan_id = current_setting('cobranzapro_test.backdated_loan')::uuid
      and cm.movement_type = 'loan_disbursement'
  $$,
  $$ values (40.00::numeric, current_setting('cobranzapro_test.today')::date - 1) $$,
  'A backdated renewal disburses its new cash in the cash day of its start date'
);

select is(
  private.realign_loan_disbursement_days(),
  2,
  'The correction moves every disbursement whose days are open'
);

select is(
  (
    select cm.business_date
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where l.customer_id = 'b5100000-0000-0000-0000-000000000005'
      and cm.movement_type = 'loan_disbursement'
  ),
  current_setting('cobranzapro_test.today')::date - 6,
  'A disbursement booked on its registration day returns to the start date'
);

select results_eq(
  $$
    select cm.movement_type, cm.business_date
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where l.customer_id = 'b5100000-0000-0000-0000-000000000006'
    order by cm.movement_type
  $$,
  $$
    values
      ('loan_disbursement'::text, current_setting('cobranzapro_test.today')::date - 8),
      ('loan_void'::text, current_setting('cobranzapro_test.today')::date - 8)
  $$,
  'A voided loan keeps its disbursement and its reversal on the same day'
);

select is(
  (
    select cm.business_date
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where l.customer_id = 'b5100000-0000-0000-0000-000000000007'
      and cm.movement_type = 'loan_disbursement'
  ),
  current_setting('cobranzapro_test.today')::date - 1,
  'A disbursement whose start day is validated stays where it is'
);

select is(
  (
    select count(*)
    from private.audit_log al
    join public.cash_movements cm on cm.id = al.row_id
    join public.loans l on l.id = cm.loan_id
    where al.table_name = 'cash_movements'
      and al.reason = 'Loan disbursement moved to the loan start date'
      and l.customer_id in (
        'b5100000-0000-0000-0000-000000000005',
        'b5100000-0000-0000-0000-000000000006'
      )
  ),
  3::bigint,
  'Auditoria records every moved movement with the system reason'
);

select is(
  private.realign_loan_disbursement_days(),
  0,
  'Running the correction again moves nothing'
);

select * from finish();

rollback;
