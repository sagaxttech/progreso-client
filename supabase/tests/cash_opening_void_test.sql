begin;

select set_config(
  'app.test_business_timestamp',
  (((now() at time zone 'America/Lima')::date + time '12:00:00') at time zone 'America/Lima')::text,
  true
);

create extension if not exists pgtap with schema extensions;

select plan(23);

-- Back office voids the opening float of a collector's cash day
-- (20261228015921_void_cash_opening.sql): the movement is re-typed, never deleted, the
-- expected cash drops at once, the correct opening can be registered afterwards and Auditoría
-- shows the registration and the void.

select set_config(
  'cobranzapro_test.today',
  ((now() at time zone 'America/Lima')::date)::text,
  true
);

insert into auth.users (id, email) values
  ('c8400000-0000-0000-0000-000000000001', 'opening.admin@test.local'),
  ('c8400000-0000-0000-0000-000000000002', 'opening.supervisor@test.local'),
  ('c8400000-0000-0000-0000-000000000003', 'opening.collector.a@test.local');

insert into public.profiles (id, dni, full_name, role, active, must_change_pin) values
  ('c8400000-0000-0000-0000-000000000001', '97600001', 'Opening Admin', 'admin', true, false),
  ('c8400000-0000-0000-0000-000000000002', '97600002', 'Opening Supervisor', 'supervisor', true, false),
  ('c8400000-0000-0000-0000-000000000003', '97600003', 'Opening Collector A', 'collector', true, false);

-- Collector A collected S/ 80 in cash today.
insert into public.cash_movements (
  collector_id, direction, movement_type, amount, payment_method, business_date, created_by
)
values (
  'c8400000-0000-0000-0000-000000000003', 'inflow', 'collection', 80, 'cash',
  current_setting('cobranzapro_test.today')::date, 'c8400000-0000-0000-0000-000000000003'
);

-- Collector A submitted today's closure while the wrong opening of S/ 1,500 was still there:
-- 1,500 + 80 expected, 230 delivered.
insert into public.cash_closures (
  collector_id, business_date, expected_amount, delivered_amount, status, submitted_at, created_by
)
values (
  'c8400000-0000-0000-0000-000000000003', current_setting('cobranzapro_test.today')::date,
  1580, 230, 'submitted', now(), 'c8400000-0000-0000-0000-000000000003'
);

-- ============================================================
-- 1. Privileges
-- ============================================================

select ok(
  has_function_privilege('authenticated', 'public.void_cash_opening(uuid,date,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.void_cash_opening(uuid,date,text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.void_cash_opening(uuid,date,text)', 'EXECUTE'),
  'Only authenticated callers may execute void_cash_opening'
);

select ok(
  (
    select p.prosrc ~ 'private\.require_back_office_permission\(''cash_closure\.validate''\)'
    from pg_proc p
    where p.oid = to_regprocedure('public.void_cash_opening(uuid,date,text)')
  ),
  'void_cash_opening requires the cash_closure.validate permission'
);

-- ============================================================
-- 2. The wrong opening is voided
-- ============================================================

set local role authenticated;
set local request.jwt.claim.sub = 'c8400000-0000-0000-0000-000000000001';

select
  set_config('test.opening.first', r.cash_movement_id::text, true),
  set_config('test.opening.expected', r.expected_cash::text, true)
from public.register_cash_opening(
  'c8400000-0000-0000-0000-000000000003',
  current_setting('cobranzapro_test.today')::date,
  1500,
  'Apertura por error'
) r;

select ok(
  current_setting('test.opening.first') <> '',
  'An administrator registers an opening float by mistake'
);

select is(
  current_setting('test.opening.expected')::numeric,
  1580.00::numeric,
  'The wrong opening inflates the expected cash (1500 opening + 80 collected)'
);

set local request.jwt.claim.sub = 'c8400000-0000-0000-0000-000000000003';

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'Apertura registrada por error'
     ) $$,
  '42501',
  'Only administrators or supervisors may void an opening float',
  'A collector cannot void an opening float'
);

set local request.jwt.claim.sub = 'c8400000-0000-0000-0000-000000000001';

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       '   abc   '
     ) $$,
  '22023',
  'Void reason must contain between 5 and 1000 characters',
  'The reason is trimmed before its length is checked'
);

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       null
     ) $$,
  '22023',
  'Void reason must contain between 5 and 1000 characters',
  'A void needs a reason'
);

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date - 1,
       'Apertura registrada por error'
     ) $$,
  '22023',
  'No opening float registered for this collector and date',
  'A day without an opening has nothing to void'
);

select results_eq(
  $$
    select voided_amount, expected_cash
    from public.void_cash_opening(
      'c8400000-0000-0000-0000-000000000003',
      current_setting('cobranzapro_test.today')::date,
      '  Apertura registrada por error  '
    )
  $$,
  $$ values (1500.00::numeric, 80.00::numeric) $$,
  'The void returns the voided amount and the expected cash without it'
);

select results_eq(
  $$
    select direction, movement_type, amount, business_date, notes, created_by
    from public.cash_movements
    where id = current_setting('test.opening.first')::uuid
  $$,
  $$
    values (
      'inflow'::public.cash_direction,
      'opening_float_voided'::text,
      1500.00::numeric,
      current_setting('cobranzapro_test.today')::date,
      'Apertura por error'::text,
      'c8400000-0000-0000-0000-000000000001'::uuid
    )
  $$,
  'The movement is re-typed, not deleted, and keeps its amount, day, notes and author'
);

select results_eq(
  $$
    select opening_amount, cash_collected_amount
    from public.collector_cash_day_breakdown
    where collector_id = 'c8400000-0000-0000-0000-000000000003'
      and business_date = current_setting('cobranzapro_test.today')::date
  $$,
  $$ values (0.00::numeric, 80.00::numeric) $$,
  'The cash closure breakdown no longer counts the voided opening'
);

select is(
  (
    select expected_amount
    from public.cash_closures
    where collector_id = 'c8400000-0000-0000-0000-000000000003'
      and business_date = current_setting('cobranzapro_test.today')::date
  ),
  1580.00::numeric,
  'The submitted closure keeps its snapshot until it is validated'
);

reset role;

select results_eq(
  $$
    select reason, actor_user_id, old_data ->> 'movement_type', new_data ->> 'movement_type'
    from private.audit_log
    where table_name = 'cash_movements'
      and row_id = current_setting('test.opening.first')::uuid
    order by id desc
    limit 1
  $$,
  $$
    values (
      'Apertura registrada por error'::text,
      'c8400000-0000-0000-0000-000000000001'::uuid,
      'opening_float'::text,
      'opening_float_voided'::text
    )
  $$,
  'The void is audited with its trimmed reason and who did it'
);

set local role authenticated;

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'Apertura registrada por error'
     ) $$,
  '22023',
  'No opening float registered for this collector and date',
  'An opening cannot be voided twice'
);

-- ============================================================
-- 3. The correct opening is registered afterwards
-- ============================================================

select set_config(
  'test.opening.second.expected',
  (
    select expected_cash::text
    from public.register_cash_opening(
      'c8400000-0000-0000-0000-000000000003',
      current_setting('cobranzapro_test.today')::date,
      150
    )
  ),
  true
);

select is(
  current_setting('test.opening.second.expected')::numeric,
  230.00::numeric,
  'The correct opening can be registered after the void (150 opening + 80 collected)'
);

set local request.jwt.claim.sub = 'c8400000-0000-0000-0000-000000000002';

select lives_ok(
  $$ select * from public.register_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date - 1,
       120
     ) $$,
  'A supervisor registers an opening on the wrong day'
);

select results_eq(
  $$
    select voided_amount, expected_cash
    from public.void_cash_opening(
      'c8400000-0000-0000-0000-000000000003',
      current_setting('cobranzapro_test.today')::date - 1,
      'Apertura registrada en la fecha equivocada'
    )
  $$,
  $$ values (120.00::numeric, 0.00::numeric) $$,
  'A supervisor voids an opening of a previous day'
);

-- ============================================================
-- 4. A validated day is immutable
-- ============================================================

set local request.jwt.claim.sub = 'c8400000-0000-0000-0000-000000000001';

select results_eq(
  $$
    select expected_amount, delivered_amount, difference_amount, closure_status
    from public.validate_cash_closure(
      (
        select id from public.cash_closures
        where collector_id = 'c8400000-0000-0000-0000-000000000003'
          and business_date = current_setting('cobranzapro_test.today')::date
      )
    )
  $$,
  $$
    values (230.00::numeric, 230.00::numeric, 0.00::numeric, 'validated'::public.cash_closure_status)
  $$,
  'Validation recomputes the expected cash without the voided opening'
);

select throws_ok(
  $$ select * from public.void_cash_opening(
       'c8400000-0000-0000-0000-000000000003',
       current_setting('cobranzapro_test.today')::date,
       'Apertura registrada por error'
     ) $$,
  '22023',
  'Cannot void an opening once the cash closure has been validated',
  'The opening of a validated day cannot be voided'
);

-- ============================================================
-- 5. Auditoría
-- ============================================================

select is(
  (
    select string_agg(
      e.action || ':' || e.actor_name || ':' || e.subject_name || ':'
        || coalesce(e.reason, '-') || ':' || e.amount::text,
      ' | ' order by e.action
    )
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 1,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.entity_id = current_setting('test.opening.first')::uuid
  ),
  'cash_opening_registered:Opening Admin:Opening Collector A:-:1500.00'
    || ' | cash_opening_voided:Opening Admin:Opening Collector A:Apertura registrada por error:1500.00',
  'Auditoría shows who registered the opening and who voided it, and why'
);

select is(
  (
    select string_agg(e.amount::text, ',' order by e.amount)
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 1,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.action = 'cash_opening_registered'
      and e.subject_name = 'Opening Collector A'
  ),
  '120.00,150.00,1500.00',
  'Every opening is listed with the amount it was registered with, voided or not'
);

select is(
  (
    select string_agg(
      (c.value ->> 'field') || '=' || coalesce(c.value ->> 'after', '-'),
      ' | ' order by c.value ->> 'field'
    )
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 1,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    cross join lateral jsonb_array_elements(e.changes) c
    where e.entity_id = current_setting('test.opening.first')::uuid
      and e.action = 'cash_opening_registered'
  ),
  'amount=1500.00 | business_date=' || current_setting('cobranzapro_test.today')
    || ' | collector_id=Opening Collector A | notes=Apertura por error',
  'The registration lists the values the opening was created with'
);

select is(
  (
    select e.changes
    from public.admin_list_audit_events(
      current_setting('cobranzapro_test.today')::date - 1,
      current_setting('cobranzapro_test.today')::date,
      'cash', null, null, 200, 0
    ) e
    where e.entity_id = current_setting('test.opening.first')::uuid
      and e.action = 'cash_opening_voided'
  ),
  '[{"field": "movement_type", "before": "opening_float", "after": "opening_float_voided"}]'::jsonb,
  'The void shows the movement type it changed'
);

reset role;

select * from finish();

rollback;
