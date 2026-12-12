-- Idempotent cash expenses and allowance requests
-- (odd/tasks/cash-expense-allowance-idempotency.md, S1-S2).
--
-- Collectors operate on mobile 4G networks. If the response of `request_cash_expense` or
-- `request_cash_allowance` is lost after commit, retrying with the same client-generated
-- `operation_id` returns the original row instead of creating a duplicate expense or raising a
-- false pending-request collision / creating a second allowance after review.
--
-- Concurrency: before a cash_closures row exists for the day, locking `cash_closures FOR UPDATE`
-- locks zero rows, so transaction-scoped advisory locks keyed by `p_operation_id` serialize
-- concurrent retries of the same operation while the partial unique indexes enforce uniqueness.
--
-- PostgREST cannot disambiguate overloaded RPCs, so the previous 5-arg `request_cash_expense` and
-- 3-arg `request_cash_allowance` signatures are dropped and recreated with trailing
-- `p_operation_id uuid default null` and identical `{postgres, authenticated}` privileges.

alter table public.cash_expenses
  add column if not exists operation_id uuid;

comment on column public.cash_expenses.operation_id is
  'Client-generated id of the operation that requested the expense; repeating it returns this expense.';

create unique index if not exists cash_expenses_operation_id_unique_idx
  on public.cash_expenses (operation_id)
  where operation_id is not null;

alter table public.cash_allowance_requests
  add column if not exists operation_id uuid;

comment on column public.cash_allowance_requests.operation_id is
  'Client-generated id of the operation that requested the allowance; repeating it returns this request.';

create unique index if not exists cash_allowance_requests_operation_id_unique_idx
  on public.cash_allowance_requests (operation_id)
  where operation_id is not null;

-- ============================================================
-- 1. request_cash_expense (6 arguments)
-- ============================================================

drop function if exists public.request_cash_expense(
  date,
  public.cash_expense_category,
  numeric,
  text,
  uuid
);

create function public.request_cash_expense(
  p_business_date date,
  p_category public.cash_expense_category,
  p_amount numeric,
  p_description text default null,
  p_collector_id uuid default null,
  p_operation_id uuid default null
)
returns table (
  expense_id uuid,
  collector_id uuid,
  business_date date,
  category public.cash_expense_category,
  amount numeric,
  status public.cash_expense_status
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_collector_id uuid;
  v_expense_id uuid;
  v_closure_status public.cash_closure_status;
  v_existing record;
begin
  if v_actor is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select private.current_app_role() into v_role;

  if v_role is null then
    raise exception 'Active application profile required'
      using errcode = '42501';
  end if;

  if v_role = 'collector'::public.app_role then
    if p_collector_id is not null and p_collector_id <> v_actor then
      raise exception 'Collector cannot request an expense for another portfolio'
        using errcode = '42501';
    end if;
    v_collector_id := v_actor;
  elsif v_role in ('admin'::public.app_role, 'supervisor'::public.app_role) then
    if p_collector_id is null then
      raise exception 'Collector is required when an administrator requests an expense'
        using errcode = '22023';
    end if;
    v_collector_id := p_collector_id;
  else
    raise exception 'Insufficient privileges'
      using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = v_collector_id
      and p.role = 'collector'::public.app_role
      and p.active = true
  ) then
    raise exception 'Expense must be requested for an active collector'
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
      ce.requested_by
    into v_existing
    from public.cash_expenses ce
    where ce.operation_id = p_operation_id;

    if found then
      if v_existing.requested_by is distinct from v_actor
         or v_existing.collector_id is distinct from v_collector_id
         or v_existing.business_date is distinct from p_business_date
         or v_existing.category is distinct from p_category
         or v_existing.amount <> p_amount::numeric(12,2)
      then
        raise exception 'Operation id was already used for a different expense'
          using errcode = '22023';
      end if;

      return query
      select
        v_existing.id,
        v_existing.collector_id,
        v_existing.business_date,
        v_existing.category,
        v_existing.amount,
        v_existing.status;

      return;
    end if;
  end if;

  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = v_collector_id
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status = 'validated'::public.cash_closure_status then
    raise exception 'Cannot request an expense once the cash closure has been validated'
      using errcode = '22023';
  end if;

  insert into public.cash_expenses (
    collector_id,
    business_date,
    category,
    amount,
    description,
    status,
    requested_by,
    operation_id
  )
  values (
    v_collector_id,
    p_business_date,
    p_category,
    p_amount::numeric(12,2),
    nullif(btrim(p_description), ''),
    'pending'::public.cash_expense_status,
    v_actor,
    p_operation_id
  )
  returning id into v_expense_id;

  return query
  select ce.id, ce.collector_id, ce.business_date, ce.category, ce.amount, ce.status
  from public.cash_expenses ce
  where ce.id = v_expense_id;
end;
$function$;

revoke all on function public.request_cash_expense(
  date,
  public.cash_expense_category,
  numeric,
  text,
  uuid,
  uuid
) from public, anon, service_role;

grant execute on function public.request_cash_expense(
  date,
  public.cash_expense_category,
  numeric,
  text,
  uuid,
  uuid
) to authenticated;

-- ============================================================
-- 2. request_cash_allowance (4 arguments)
-- ============================================================

drop function if exists public.request_cash_allowance(date, numeric, text);

create function public.request_cash_allowance(
  p_business_date date,
  p_amount numeric,
  p_notes text default null,
  p_operation_id uuid default null
)
returns table (
  request_id uuid,
  collector_id uuid,
  business_date date,
  amount numeric,
  status public.cash_allowance_request_status,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_request_id uuid;
  v_created_at timestamptz;
  v_closure_status public.cash_closure_status;
  v_existing record;
  v_constraint_name text;
begin
  if v_actor is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select private.current_app_role() into v_role;

  if v_role is null then
    raise exception 'Active application profile required'
      using errcode = '42501';
  end if;

  if v_role <> 'collector'::public.app_role then
    raise exception 'Only collectors may request an allowance'
      using errcode = '42501';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if p_business_date <> (now() at time zone 'America/Lima')::date then
    raise exception 'Allowances may only be requested for the current business date'
      using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Allowance amount must be greater than zero'
      using errcode = '22023';
  end if;

  if p_amount <> round(p_amount, 2) then
    raise exception 'Allowance amount may contain at most two decimals'
      using errcode = '22023';
  end if;

  if p_operation_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('cash_allowance:' || p_operation_id::text, 0)
    );

    select
      car.id,
      car.collector_id,
      car.business_date,
      car.amount,
      car.status,
      car.requested_by,
      car.created_at
    into v_existing
    from public.cash_allowance_requests car
    where car.operation_id = p_operation_id;

    if found then
      if v_existing.requested_by is distinct from v_actor
         or v_existing.collector_id is distinct from v_actor
         or v_existing.business_date is distinct from p_business_date
         or v_existing.amount <> p_amount::numeric(12,2)
      then
        raise exception 'Operation id was already used for a different allowance request'
          using errcode = '22023';
      end if;

      return query
      select
        v_existing.id,
        v_existing.collector_id,
        v_existing.business_date,
        v_existing.amount,
        v_existing.status,
        v_existing.created_at;

      return;
    end if;
  end if;

  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = v_actor
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status = 'validated'::public.cash_closure_status then
    raise exception 'Cannot request an allowance once the cash closure has been validated'
      using errcode = '22023';
  end if;

  insert into public.cash_allowance_requests (
    collector_id,
    business_date,
    amount,
    notes,
    requested_by,
    operation_id
  )
  values (
    v_actor,
    p_business_date,
    p_amount::numeric(12,2),
    nullif(btrim(p_notes), ''),
    v_actor,
    p_operation_id
  )
  returning cash_allowance_requests.id, cash_allowance_requests.created_at
  into v_request_id, v_created_at;

  return query
  select
    v_request_id,
    v_actor,
    p_business_date,
    p_amount::numeric(12,2),
    'pending'::public.cash_allowance_request_status,
    v_created_at;
exception
  when unique_violation then
    get stacked diagnostics v_constraint_name = constraint_name;
    if v_constraint_name = 'cash_allowance_requests_operation_id_unique_idx' then
      raise exception 'Operation id was already used for a different allowance request'
        using errcode = '22023';
    end if;
    raise exception 'A pending allowance request already exists for this business date'
      using errcode = '23505';
end;
$function$;

revoke all on function public.request_cash_allowance(
  date,
  numeric,
  text,
  uuid
) from public, anon, service_role;

grant execute on function public.request_cash_allowance(
  date,
  numeric,
  text,
  uuid
) to authenticated;
