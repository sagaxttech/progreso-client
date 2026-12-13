-- ============================================================
-- PROGRESO - LOAN DISBURSEMENTS COUNT ON THE LOAN START DATE
--
-- Field test (PROD, 2026-12-12):
--   * Every loan RPC booked its disbursement on the day it was registered
--     (now() in Lima), not on the loan's start date. A collector's cash
--     closure of 12/12 listed loans dated 11/12 and 13/10 that were only
--     registered that day; another collector's listed one dated 03/12.
--   * 198 disbursements (S/ 106,050) sat on a day other than their start
--     date, most of them from the historical loads of 24/11 and 01/12.
--
-- Rule approved on 2026-12-12, the one backdated payments already follow
-- (20261211032716_register_payment_backdate_guards.sql):
--   * A loan's disbursement belongs to the cash day of its start date
--     (loans.started_on). admin_create_loan, collector_create_customer_loan,
--     collector_create_loan and renew_loan book it there.
--   * Changing the start date in admin_update_loan (also used by
--     resolve_edit_loan_request) moves the disbursement; Auditoría shows the
--     move with the reason of the edit.
--   * A loan cannot start after today in Lima.
--   * Collectors only register loans dated today. An earlier date is
--     registered by back office, like a backdated payment.
--   * A validated cash day stays immutable (FIN-001): the trigger
--     cash_movements_block_validated_days rejects a disbursement booked on,
--     or moved into or out of, a validated day.
--
-- The five RPCs are patched from their current definition, like
-- 20261123190000_apply_access_permissions.sql, so their permission line
-- stays the first statement. A later migration that redefines any of them
-- must keep the start date checks and book the disbursement on
-- p_started_on; loan_disbursement_start_date_test.sql fails otherwise.
--
-- Existing disbursements move to their start date through
-- private.realign_loan_disbursement_days(), audited with the system reason
-- 'Loan disbursement moved to the loan start date'. The loan_void reversal
-- of a voided loan booked on that same day moves with it. Days with a
-- validated closure are skipped. On PROD (2026-12-12) that moves 195 of the
-- 198 disbursements and 1 loan void; the 3 that touch the validated
-- 2026-11-11 stay where they are.
--
-- Rollback: restore the five RPCs from their previous definitions
-- (admin_create_loan 20261021232400, admin_update_loan 20261123161257,
-- collector_create_customer_loan 20261208155931, collector_create_loan
-- 20261024221000 and renew_loan 20261024220000, adding back the permission
-- line of 20261123190000) and drop private.realign_loan_disbursement_days.
-- Moved movements keep their previous day in private.audit_log.old_data.
-- ============================================================


-- ============================================================
-- 1. Start date rules and disbursement day in the loan RPCs
-- ============================================================

do $patch$
declare
  v_lima_today constant text := '(now() at time zone ''America/Lima'')::date';
  v_target record;
  v_oid oid;
  v_definition text;
  v_patched text;
  v_before text;
  v_checks text;
begin
  for v_target in
    select *
    from (values
      (
        'public.admin_create_loan(uuid,numeric,numeric,public.loan_frequency,integer,date,date)',
        true,
        null::text,
        false
      ),
      (
        'public.admin_update_loan(uuid,numeric,numeric,public.loan_frequency,integer,date,text)',
        false,
        null::text,
        true
      ),
      (
        'public.collector_create_customer_loan(text,text,text,text,text,numeric,numeric,public.loan_frequency,integer,date,text)',
        true,
        'p_started_on <> ' || v_lima_today,
        false
      ),
      (
        'public.collector_create_loan(uuid,numeric,numeric,public.loan_frequency,integer,date)',
        true,
        'p_started_on <> ' || v_lima_today,
        false
      ),
      (
        'public.renew_loan(uuid,numeric,numeric,public.loan_frequency,integer,date)',
        true,
        E'v_role = ''collector''::public.app_role\n    and p_started_on <> ' || v_lima_today,
        false
      )
    ) as target(signature, books_disbursement, collector_rule, moves_disbursement)
  loop
    v_oid := to_regprocedure(v_target.signature);

    if v_oid is null then
      raise exception 'Cannot apply loan start date rules: function % does not exist',
        v_target.signature;
    end if;

    v_definition := pg_get_functiondef(v_oid);

    -- Already patched: keep the migration idempotent.
    if position('Loan start date cannot be in the future' in v_definition) > 0 then
      continue;
    end if;

    v_patched := v_definition;

    -- The disbursement insert is the only place that uses today's Lima date.
    if v_target.books_disbursement then
      if array_length(string_to_array(v_patched, v_lima_today), 1) <> 2 then
        raise exception 'Cannot apply loan start date rules: % must use today''s Lima date exactly once',
          v_target.signature;
      end if;

      v_patched := replace(v_patched, v_lima_today, 'p_started_on');
    end if;

    -- The new checks go right after the required start date check.
    if array_length(
      string_to_array(v_patched, 'raise exception ''Loan start date is required'''),
      1
    ) <> 2 then
      raise exception 'Cannot apply loan start date rules: % must check the start date exactly once',
        v_target.signature;
    end if;

    v_checks := format(
      E'\n\n  if p_started_on > %s then\n'
        || E'    raise exception ''Loan start date cannot be in the future''\n'
        || E'      using errcode = ''22023'';\n'
        || E'  end if;',
      v_lima_today
    );

    if v_target.collector_rule is not null then
      v_checks := v_checks || format(
        E'\n\n  if %s\n  then\n'
          || E'    raise exception ''Collectors can only register loans dated today''\n'
          || E'      using errcode = ''22023'';\n'
          || E'  end if;',
        v_target.collector_rule
      );
    end if;

    v_before := v_patched;
    v_patched := regexp_replace(
      v_patched,
      E'(raise exception ''Loan start date is required''[^;]*;\\s*end if;)',
      E'\\1' || replace(v_checks, E'\\', E'\\\\')
    );

    if v_patched = v_before then
      raise exception 'Cannot apply loan start date rules: no start date check found in %',
        v_target.signature;
    end if;

    -- A new start date takes the disbursement to its cash day.
    if v_target.moves_disbursement then
      v_before := v_patched;
      v_patched := regexp_replace(
        v_patched,
        E'(where public\\.cash_movements\\.id = v_disbursement_id;\\s*end if;)',
        E'\\1\n\n'
          || E'  -- The disbursement belongs to the cash day of the start date.\n'
          || E'  update public.cash_movements cm\n'
          || E'  set business_date = p_started_on\n'
          || E'  where cm.loan_id = p_loan_id\n'
          || E'    and cm.movement_type = ''loan_disbursement''\n'
          || E'    and cm.business_date <> p_started_on;'
      );

      if v_patched = v_before then
        raise exception 'Cannot apply loan start date rules: no disbursement update found in %',
          v_target.signature;
      end if;
    end if;

    execute v_patched;
  end loop;
end;
$patch$;


-- ============================================================
-- 2. Move existing disbursements to their loan's start date
-- ============================================================

-- Also useful after loading rows with session_replication_role = replica,
-- where no RPC books them. Returns how many disbursements moved.
create or replace function private.realign_loan_disbursement_days()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_moved integer;
begin
  perform set_config(
    'app.audit_reason',
    'Loan disbursement moved to the loan start date',
    true
  );

  with candidates as (
    select
      cm.id,
      cm.collector_id,
      cm.business_date as booked_on,
      l.started_on
    from public.cash_movements cm
    join public.loans l on l.id = cm.loan_id
    where cm.movement_type = 'loan_disbursement'
      and cm.business_date <> l.started_on
      and l.started_on <= (now() at time zone 'America/Lima')::date
      and not exists (
        select 1
        from public.cash_closures cc
        where cc.collector_id = cm.collector_id
          and cc.business_date in (cm.business_date, l.started_on)
          and cc.status = 'validated'::public.cash_closure_status
      )
  ),
  -- A voided loan gave its cash back on the disbursement's day: keep both
  -- movements on the same day.
  moved_reversals as (
    update public.cash_movements reversal
    set business_date = candidates.started_on
    from candidates
    where reversal.reversal_of_id = candidates.id
      and reversal.movement_type = 'loan_void'
      and reversal.collector_id = candidates.collector_id
      and reversal.business_date = candidates.booked_on
    returning reversal.id
  ),
  moved as (
    update public.cash_movements cm
    set business_date = candidates.started_on
    from candidates
    where cm.id = candidates.id
    returning cm.id
  )
  select count(*)::integer
    into v_moved
  from moved;

  perform set_config('app.audit_reason', '', true);

  return v_moved;
end;
$$;

revoke all
on function private.realign_loan_disbursement_days()
from public, anon, authenticated;

do $$
begin
  perform private.realign_loan_disbursement_days();
end;
$$;
