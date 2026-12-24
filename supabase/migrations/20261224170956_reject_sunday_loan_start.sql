-- ============================================================
-- PROGRESO - A LOAN CANNOT START ON A SUNDAY
--
-- Rule approved on 2026-12-24: no collections and no loans happen on
-- Sundays. A loan dated on a Sunday has its disbursement booked on a day
-- without a cash closure, and a weekly loan that starts on a Sunday puts
-- every installment on a Sunday (started_on + 7n). PROD had one such loan,
-- already renewed; no active loan starts on a Sunday.
--
-- The five loan RPCs reject a Sunday start date:
--   admin_create_loan, admin_update_loan (also used by
--   resolve_edit_loan_request), collector_create_customer_loan,
--   collector_create_loan and renew_loan.
-- The check runs right after the required start date check, before the
-- future date and "collectors only register loans dated today" checks, so a
-- Sunday date always gets the same message.
--
-- Existing loans are not touched: an edit that keeps a past Sunday start
-- date is rejected and must choose another date.
--
-- pgTAP fixtures and the local seed create loans relative to today, so they
-- would fail whenever the suite runs on (or near) a Sunday. They turn the
-- rule off with the transaction GUC app.test_allow_sunday_loan_start = on,
-- honored only when session_user = 'postgres', the same precedent as
-- app.test_business_timestamp in private.current_business_timestamp().
-- PostgREST connects as authenticator, so clients cannot spoof it.
--
-- The RPCs are patched from their current definition, like
-- 20261213041109_loan_disbursement_on_start_date.sql, so their permission
-- line and start date checks stay in place. A later migration that
-- redefines any of them must keep the Sunday check;
-- loan_sunday_start_test.sql fails otherwise.
--
-- Rollback: patch the five RPCs from their current definition again,
-- removing the "Loan start date cannot be a Sunday" block, then drop
-- private.loan_start_on_sunday_allowed().
-- ============================================================


-- ============================================================
-- 1. Test-only switch
-- ============================================================

create or replace function private.loan_start_on_sunday_allowed()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  -- pgTAP and the local seed connect as postgres; PostgREST requests use a
  -- different session_user, so authenticated clients cannot use this GUC.
  select session_user = 'postgres'
    and coalesce(current_setting('app.test_allow_sunday_loan_start', true), '') = 'on';
$$;

revoke all on function private.loan_start_on_sunday_allowed() from public, anon, authenticated;


-- ============================================================
-- 2. Sunday check in the loan RPCs
-- ============================================================

do $patch$
declare
  v_signature text;
  v_oid oid;
  v_definition text;
  v_patched text;
  v_check constant text :=
    E'\n\n  if extract(isodow from p_started_on) = 7\n'
      || E'    and not private.loan_start_on_sunday_allowed()\n'
      || E'  then\n'
      || E'    raise exception ''Loan start date cannot be a Sunday''\n'
      || E'      using errcode = ''22023'';\n'
      || E'  end if;';
begin
  foreach v_signature in array array[
    'public.admin_create_loan(uuid,numeric,numeric,public.loan_frequency,integer,date,date)',
    'public.admin_update_loan(uuid,numeric,numeric,public.loan_frequency,integer,date,text)',
    'public.collector_create_customer_loan(text,text,text,text,text,numeric,numeric,public.loan_frequency,integer,date,text)',
    'public.collector_create_loan(uuid,numeric,numeric,public.loan_frequency,integer,date)',
    'public.renew_loan(uuid,numeric,numeric,public.loan_frequency,integer,date)'
  ]
  loop
    v_oid := to_regprocedure(v_signature);

    if v_oid is null then
      raise exception 'Cannot apply the Sunday loan rule: function % does not exist',
        v_signature;
    end if;

    v_definition := pg_get_functiondef(v_oid);

    -- Already patched: keep the migration idempotent.
    if position('Loan start date cannot be a Sunday' in v_definition) > 0 then
      continue;
    end if;

    if array_length(
      string_to_array(v_definition, 'raise exception ''Loan start date is required'''),
      1
    ) <> 2 then
      raise exception 'Cannot apply the Sunday loan rule: % must check the start date exactly once',
        v_signature;
    end if;

    v_patched := regexp_replace(
      v_definition,
      E'(raise exception ''Loan start date is required''[^;]*;\\s*end if;)',
      E'\\1' || v_check
    );

    if v_patched = v_definition then
      raise exception 'Cannot apply the Sunday loan rule: no start date check found in %',
        v_signature;
    end if;

    execute v_patched;
  end loop;
end;
$patch$;
