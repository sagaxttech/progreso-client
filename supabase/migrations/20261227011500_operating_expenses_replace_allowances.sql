-- ============================================================
-- PROGRESO - OPERATING EXPENSES REPLACE ALLOWANCES (VIÁTICOS)
--
-- Field test (PROD, 2026-12-26):
--   * A collector's closure expected S/ 256 although he only had S/ 176.
--     An approved viático of S/ 40 was booked as an `allowance` INFLOW, so the
--     system asked him to deliver S/ 40 that nobody had handed him.
--
-- Rule approved on 2026-12-26:
--   * A viático is not extra cash: the collector pays it out of the cash he
--     already holds (opening float and collections). It is an operating
--     expense, an OUTFLOW that reduces the cash he must deliver.
--   * Viáticos disappear as a separate concept. Everything is a
--     "gasto operativo" (`cash_expenses`).
--   * Collectors keep requesting expenses (`request_cash_expense`, pending
--     until reviewed). Back office (permission `cash_closure.validate`) can
--     now also register an expense directly, already approved, with
--     `register_cash_expense`.
--   * Existing viáticos become operating expenses, so Analíticas counts them:
--       - approved: its `allowance` inflow becomes an `operating_expense`
--         outflow, and an approved `cash_expenses` row (category 'other')
--         points to that movement;
--       - pending: a pending `cash_expenses` row (category 'other') is
--         created for review;
--       - rejected: nothing to convert;
--       - on a validated cash day: left untouched (FIN-001).
--     The allowance row stays as history; `cash_expenses.
--     converted_from_allowance_request_id` links both, which also makes the
--     conversion idempotent. Movements changed are audited with the reason
--     'Allowance converted to operating expense'.
--   * `request_cash_allowance` and `review_cash_allowance_request` are
--     retired for API callers (EXECUTE revoked), like `register_cash_allowance`
--     before them. Their definitions stay: the permission line of
--     `review_cash_allowance_request` is still checked by
--     access_permissions_enforcement_test.sql.
--   * `private.collector_expected_cash` and `collector_cash_day_breakdown`
--     still count `allowance` inflows, for validated days that kept them.
--   * Auditoría lists a converted viático once: `admin_list_audit_events`
--     skips the request and the review a converted expense copied from its
--     viático (patched from its current definition, like
--     20261213041109_loan_disbursement_on_start_date.sql).
--
-- Rollback: revert the converted movements to movement_type 'allowance',
-- direction 'inflow', payment_method null (private.audit_log.old_data keeps
-- them); delete the cash_expenses rows with converted_from_allowance_request_id
-- (cash_expenses has no delete guard); re-create admin_list_audit_events from
-- 20261208043457_search_normalization.sql; drop register_cash_expense,
-- private.convert_allowances_to_operating_expenses and the column; grant
-- EXECUTE on the two allowance RPCs back to authenticated.
-- ============================================================


-- ============================================================
-- 1. Link a converted expense to the allowance it came from
-- ============================================================

alter table public.cash_expenses
  add column if not exists converted_from_allowance_request_id uuid
    references public.cash_allowance_requests(id)
    on delete restrict;

comment on column public.cash_expenses.converted_from_allowance_request_id is
  'Allowance (viático) request this operating expense was converted from on 2026-12-27; null for expenses created as such.';

-- Unique: one expense per converted allowance. Also covers the foreign key.
create unique index if not exists cash_expenses_converted_from_allowance_unique_idx
  on public.cash_expenses (converted_from_allowance_request_id);


-- ============================================================
-- 2. Convert existing allowances into operating expenses
-- ============================================================

-- Idempotent: an allowance with an expense already linked is skipped.
-- Returns how many allowances were converted.
create or replace function private.convert_allowances_to_operating_expenses()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_allowance record;
  v_converted integer := 0;
begin
  perform set_config(
    'app.audit_reason',
    'Allowance converted to operating expense',
    true
  );

  for v_allowance in
    select
      ar.id,
      ar.collector_id,
      ar.business_date,
      ar.amount,
      ar.notes,
      ar.status,
      ar.cash_movement_id,
      ar.requested_by,
      ar.reviewed_by,
      ar.reviewed_at,
      ar.created_at
    from public.cash_allowance_requests ar
    where ar.status in (
        'approved'::public.cash_allowance_request_status,
        'pending'::public.cash_allowance_request_status
      )
      and not exists (
        select 1
        from public.cash_expenses ce
        where ce.converted_from_allowance_request_id = ar.id
      )
      and not exists (
        select 1
        from public.cash_closures cc
        where cc.collector_id = ar.collector_id
          and cc.business_date = ar.business_date
          and cc.status = 'validated'::public.cash_closure_status
      )
    order by ar.created_at, ar.id
    for update of ar
  loop
    if v_allowance.status = 'approved'::public.cash_allowance_request_status then
      update public.cash_movements cm
      set
        movement_type = 'operating_expense',
        direction = 'outflow'::public.cash_direction,
        payment_method = 'cash'
      where cm.id = v_allowance.cash_movement_id
        and cm.movement_type = 'allowance'
        and cm.direction = 'inflow'::public.cash_direction
        and cm.business_date = v_allowance.business_date;

      if not found then
        raise exception 'Allowance % has no allowance inflow on its day to convert', v_allowance.id;
      end if;

      insert into public.cash_expenses (
        collector_id,
        business_date,
        category,
        amount,
        description,
        status,
        cash_movement_id,
        requested_by,
        reviewed_by,
        reviewed_at,
        created_at,
        converted_from_allowance_request_id
      )
      values (
        v_allowance.collector_id,
        v_allowance.business_date,
        'other'::public.cash_expense_category,
        v_allowance.amount,
        nullif(btrim(v_allowance.notes), ''),
        'approved'::public.cash_expense_status,
        v_allowance.cash_movement_id,
        v_allowance.requested_by,
        v_allowance.reviewed_by,
        v_allowance.reviewed_at,
        v_allowance.created_at,
        v_allowance.id
      );
    else
      insert into public.cash_expenses (
        collector_id,
        business_date,
        category,
        amount,
        description,
        status,
        requested_by,
        created_at,
        converted_from_allowance_request_id
      )
      values (
        v_allowance.collector_id,
        v_allowance.business_date,
        'other'::public.cash_expense_category,
        v_allowance.amount,
        nullif(btrim(v_allowance.notes), ''),
        'pending'::public.cash_expense_status,
        v_allowance.requested_by,
        v_allowance.created_at,
        v_allowance.id
      );
    end if;

    v_converted := v_converted + 1;
  end loop;

  perform set_config('app.audit_reason', '', true);

  return v_converted;
end;
$$;

revoke all
on function private.convert_allowances_to_operating_expenses()
from public, anon, authenticated;

do $$
begin
  perform private.convert_allowances_to_operating_expenses();
end;
$$;


-- ============================================================
-- 3. Back office registers an approved expense directly
-- ============================================================

create function public.register_cash_expense(
  p_collector_id uuid,
  p_business_date date,
  p_category public.cash_expense_category,
  p_amount numeric,
  p_description text default null,
  p_operation_id uuid default null
)
returns table (
  expense_id uuid,
  collector_id uuid,
  business_date date,
  category public.cash_expense_category,
  amount numeric(12,2),
  status public.cash_expense_status,
  cash_movement_id uuid,
  expected_cash numeric(12,2)
)
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_description text := nullif(btrim(p_description), '');
  v_closure_status public.cash_closure_status;
  v_existing record;
  v_movement_id uuid;
  v_expense_id uuid;
begin
  perform private.require_back_office_permission('cash_closure.validate');

  if v_actor is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select private.current_app_role() into v_role;

  if v_role is null then
    raise exception 'Active application profile required'
      using errcode = '42501';
  end if;

  if v_role not in ('admin'::public.app_role, 'supervisor'::public.app_role) then
    raise exception 'Only administrators or supervisors may register expenses'
      using errcode = '42501';
  end if;

  if p_collector_id is null or not exists (
    select 1 from public.profiles p
    where p.id = p_collector_id
      and p.role = 'collector'::public.app_role
      and p.active = true
  ) then
    raise exception 'Expense must be registered for an active collector'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if p_business_date > (now() at time zone 'America/Lima')::date then
    raise exception 'Future expenses are not allowed'
      using errcode = '22023';
  end if;

  if p_category is null then
    raise exception 'Expense category is required'
      using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Expense amount must be greater than zero'
      using errcode = '22023';
  end if;

  if p_amount <> round(p_amount, 2) then
    raise exception 'Expense amount may contain at most two decimals'
      using errcode = '22023';
  end if;

  -- Same key space as request_cash_expense: one operation id, one expense.
  if p_operation_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('cash_expense:' || p_operation_id::text, 0)
    );

    select
      ce.id,
      ce.collector_id,
      ce.business_date,
      ce.category,
      ce.amount,
      ce.status,
      ce.requested_by,
      ce.reviewed_by
    into v_existing
    from public.cash_expenses ce
    where ce.operation_id = p_operation_id;

    if found then
      if v_existing.requested_by is distinct from v_actor
         or v_existing.reviewed_by is distinct from v_actor
         or v_existing.status <> 'approved'::public.cash_expense_status
         or v_existing.collector_id is distinct from p_collector_id
         or v_existing.business_date is distinct from p_business_date
         or v_existing.category is distinct from p_category
         or v_existing.amount <> p_amount::numeric(12,2)
      then
        raise exception 'Operation id was already used for a different expense'
          using errcode = '22023';
      end if;

      return query
      select
        ce.id,
        ce.collector_id,
        ce.business_date,
        ce.category,
        ce.amount,
        ce.status,
        ce.cash_movement_id,
        private.collector_expected_cash(ce.collector_id, ce.business_date)
      from public.cash_expenses ce
      where ce.id = v_existing.id;

      return;
    end if;
  end if;

  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = p_collector_id
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status = 'validated'::public.cash_closure_status then
    raise exception 'Cannot register an expense once the cash closure has been validated'
      using errcode = '22023';
  end if;

  insert into public.cash_movements (
    collector_id,
    direction,
    movement_type,
    amount,
    payment_method,
    occurred_at,
    business_date,
    notes,
    created_by
  )
  values (
    p_collector_id,
    'outflow'::public.cash_direction,
    'operating_expense',
    p_amount::numeric(12,2),
    'cash',
    now(),
    p_business_date,
    coalesce(v_description, p_category::text),
    v_actor
  )
  returning id into v_movement_id;

  insert into public.cash_expenses (
    collector_id,
    business_date,
    category,
    amount,
    description,
    status,
    cash_movement_id,
    requested_by,
    reviewed_by,
    reviewed_at,
    operation_id
  )
  values (
    p_collector_id,
    p_business_date,
    p_category,
    p_amount::numeric(12,2),
    v_description,
    'approved'::public.cash_expense_status,
    v_movement_id,
    v_actor,
    v_actor,
    now(),
    p_operation_id
  )
  returning id into v_expense_id;

  return query
  select
    ce.id,
    ce.collector_id,
    ce.business_date,
    ce.category,
    ce.amount,
    ce.status,
    ce.cash_movement_id,
    private.collector_expected_cash(ce.collector_id, ce.business_date)
  from public.cash_expenses ce
  where ce.id = v_expense_id;
end;
$function$;

revoke all on function public.register_cash_expense(
  uuid,
  date,
  public.cash_expense_category,
  numeric,
  text,
  uuid
) from public, anon, service_role;

grant execute on function public.register_cash_expense(
  uuid,
  date,
  public.cash_expense_category,
  numeric,
  text,
  uuid
) to authenticated;


-- ============================================================
-- 4. Retire the allowance RPCs
-- ============================================================

revoke execute
on function public.request_cash_allowance(date, numeric, text, uuid)
from public, anon, authenticated;

revoke execute
on function public.review_cash_allowance_request(uuid, boolean, text)
from public, anon, authenticated;

comment on function public.request_cash_allowance(date, numeric, text, uuid) is
  'Retired on 2026-12-27: viáticos are operating expenses (request_cash_expense / register_cash_expense).';

comment on function public.review_cash_allowance_request(uuid, boolean, text) is
  'Retired on 2026-12-27: viáticos are operating expenses (review_cash_expense).';


-- ============================================================
-- 5. Auditoría lists a converted viático once
-- ============================================================

-- A converted expense copies its viático's author and dates, so the audit
-- list would show the same request and approval twice: as viático and as
-- gasto. The viático events plus the audited movement change (reason
-- 'Allowance converted to operating expense') already tell what happened.
-- A later review of a converted pending expense is a new event and shows.
do $patch$
declare
  v_oid regprocedure := to_regprocedure(
    'public.admin_list_audit_events(date,date,text,uuid,text,integer,integer)'
  );
  v_requested constant text := 'where ce.created_at >= v_from and ce.created_at < v_to';
  v_reviewed constant text := 'where ce.reviewed_at is not null';
  v_definition text;
  v_patched text;
begin
  if v_oid is null then
    raise exception 'Cannot hide converted allowances: admin_list_audit_events does not exist';
  end if;

  v_definition := pg_get_functiondef(v_oid);

  -- Already patched: keep the migration idempotent.
  if position('converted_from_allowance_request_id' in v_definition) > 0 then
    return;
  end if;

  if array_length(string_to_array(v_definition, v_requested), 1) <> 2
     or array_length(string_to_array(v_definition, v_reviewed), 1) <> 2
  then
    raise exception 'Cannot hide converted allowances: admin_list_audit_events must list expense requests and reviews exactly once';
  end if;

  v_patched := replace(
    v_definition,
    v_requested,
    E'where ce.converted_from_allowance_request_id is null\n'
      || E'      and ce.created_at >= v_from and ce.created_at < v_to'
  );

  v_patched := replace(
    v_patched,
    v_reviewed,
    E'where ce.reviewed_at is not null\n'
      || E'      and not exists (\n'
      || E'        select 1\n'
      || E'        from public.cash_allowance_requests source_allowance\n'
      || E'        where source_allowance.id = ce.converted_from_allowance_request_id\n'
      || E'          and source_allowance.reviewed_at = ce.reviewed_at\n'
      || E'      )'
  );

  execute v_patched;
end;
$patch$;
