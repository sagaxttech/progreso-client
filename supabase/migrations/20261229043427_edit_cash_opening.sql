create or replace function private.lock_cash_closure_day(
  p_collector_id uuid,
  p_business_date date
)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_collector_id::text),
    p_business_date - date '2000-01-01'
  );
$$;

revoke all
on function private.lock_cash_closure_day(uuid, date)
from public, anon, authenticated;

do $$
begin
  if exists (
    select 1
    from public.cash_movements
    where movement_type = 'opening_float'
    group by collector_id, business_date
    having count(*) > 1
  ) then
    raise exception
      'Cannot enforce one opening float per collector and business date while duplicate rows exist';
  end if;
end;
$$;

create unique index cash_movements_opening_float_unique_idx
  on public.cash_movements (collector_id, business_date)
  where movement_type = 'opening_float';

create or replace function public.register_cash_opening(
  p_collector_id uuid,
  p_business_date date,
  p_amount numeric,
  p_notes text default null
)
returns table (
  cash_movement_id uuid,
  collector_id uuid,
  business_date date,
  amount numeric(12,2),
  expected_cash numeric(12,2)
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_movement_id uuid;
  v_closure_status public.cash_closure_status;
begin
  perform private.require_back_office_permission('cash_closure.submit');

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
    raise exception 'Only administrators or supervisors may register an opening float'
      using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_collector_id
      and p.role = 'collector'::public.app_role
      and p.active = true
  ) then
    raise exception 'Opening float must be registered for an active collector'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if p_business_date > (now() at time zone 'America/Lima')::date then
    raise exception 'Future opening floats are not allowed'
      using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Opening float amount must be greater than zero'
      using errcode = '22023';
  end if;

  if p_amount <> round(p_amount, 2) then
    raise exception 'Opening float amount may contain at most two decimals'
      using errcode = '22023';
  end if;

  perform private.lock_cash_closure_day(p_collector_id, p_business_date);

  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = p_collector_id
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status = 'validated'::public.cash_closure_status then
    raise exception 'Cannot register cash movements once the cash closure has been validated'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.cash_movements cm
    where cm.collector_id = p_collector_id
      and cm.business_date = p_business_date
      and cm.movement_type = 'opening_float'
  ) then
    raise exception 'Opening float has already been registered for this collector and date'
      using errcode = '23505';
  end if;

  insert into public.cash_movements (
    collector_id,
    direction,
    movement_type,
    amount,
    occurred_at,
    business_date,
    notes,
    created_by
  )
  values (
    p_collector_id,
    'inflow'::public.cash_direction,
    'opening_float',
    p_amount::numeric(12,2),
    now(),
    p_business_date,
    nullif(btrim(p_notes), ''),
    v_actor
  )
  returning id into v_movement_id;

  return query
  select
    v_movement_id,
    p_collector_id,
    p_business_date,
    p_amount::numeric(12,2),
    private.collector_expected_cash(p_collector_id, p_business_date);
end;
$$;

create or replace function public.update_cash_opening(
  p_collector_id uuid,
  p_business_date date,
  p_amount numeric,
  p_reason text
)
returns table (
  cash_movement_id uuid,
  collector_id uuid,
  business_date date,
  amount numeric(12,2),
  expected_cash numeric(12,2)
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_movement_id uuid;
  v_closure_status public.cash_closure_status;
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

  if v_role not in ('admin'::public.app_role, 'supervisor'::public.app_role) then
    raise exception 'Only administrators or supervisors may edit an opening float'
      using errcode = '42501';
  end if;

  perform private.require_back_office_permission('cash_closure.submit');

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_collector_id
      and p.role = 'collector'::public.app_role
      and p.active = true
  ) then
    raise exception 'Opening float must be registered for an active collector'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if p_business_date > (now() at time zone 'America/Lima')::date then
    raise exception 'Future opening floats are not allowed'
      using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Opening float amount must be greater than zero'
      using errcode = '22023';
  end if;

  if p_amount <> round(p_amount, 2) then
    raise exception 'Opening float amount may contain at most two decimals'
      using errcode = '22023';
  end if;

  if p_reason is null or length(btrim(p_reason)) not between 5 and 300 then
    raise exception 'Opening correction reason must contain between 5 and 300 characters'
      using errcode = '22023';
  end if;

  perform private.lock_cash_closure_day(p_collector_id, p_business_date);

  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = p_collector_id
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status <> 'draft'::public.cash_closure_status then
    raise exception 'Opening float cannot be edited after cash closure submission'
      using errcode = '22023';
  end if;

  select cm.id into v_movement_id
  from public.cash_movements cm
  where cm.collector_id = p_collector_id
    and cm.business_date = p_business_date
    and cm.movement_type = 'opening_float'
  for update;

  if not found then
    raise exception 'Opening float was not found for this collector and date'
      using errcode = '22023';
  end if;

  perform set_config('app.audit_reason', btrim(p_reason), true);

  update public.cash_movements
  set amount = p_amount::numeric(12,2)
  where id = v_movement_id;

  return query
  select
    v_movement_id,
    p_collector_id,
    p_business_date,
    p_amount::numeric(12,2),
    private.collector_expected_cash(p_collector_id, p_business_date);
end;
$$;

revoke execute
on function public.update_cash_opening(uuid, date, numeric, text)
from public, anon;

grant execute
on function public.update_cash_opening(uuid, date, numeric, text)
to authenticated;

create or replace function public.submit_cash_closure(
  p_business_date date,
  p_delivered_amount numeric,
  p_observation text default null
)
returns table (
  closure_id uuid,
  expected_amount numeric(12,2),
  delivered_amount numeric(12,2),
  difference_amount numeric(12,2),
  closure_status public.cash_closure_status
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_role public.app_role;

  v_closure_id uuid;
  v_existing_status public.cash_closure_status;
  v_exists boolean;

  v_expected numeric(12,2);
  v_observation text;
begin
  v_actor := auth.uid();

  if v_actor is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select private.current_app_role()
    into v_role;

  if v_role is null then
    raise exception 'Active application profile required'
      using errcode = '42501';
  end if;

  if v_role <> 'collector'::public.app_role then
    raise exception 'Only collectors may submit their cash closure'
      using errcode = '42501';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if p_business_date >
     (now() at time zone 'America/Lima')::date
  then
    raise exception 'Future cash closures are not allowed'
      using errcode = '22023';
  end if;

  if p_delivered_amount is null
     or p_delivered_amount < 0
  then
    raise exception 'Delivered amount cannot be negative'
      using errcode = '22023';
  end if;

  if p_delivered_amount <> round(p_delivered_amount, 2) then
    raise exception 'Delivered amount may contain at most two decimals'
      using errcode = '22023';
  end if;

  perform private.lock_cash_closure_day(v_actor, p_business_date);

  select cc.id, cc.status
    into v_closure_id, v_existing_status
  from public.cash_closures cc
  where cc.collector_id = v_actor
    and cc.business_date = p_business_date
  for update;

  v_exists := found;

  if v_exists
     and v_existing_status = 'validated'::public.cash_closure_status
  then
    raise exception 'Validated cash closure cannot be resubmitted'
      using errcode = '22023';
  end if;

  v_expected := private.collector_expected_cash(v_actor, p_business_date);
  v_observation := nullif(btrim(p_observation), '');

  if p_delivered_amount <> v_expected and v_observation is null then
    raise exception 'An observation is required when the delivered amount differs from the expected amount'
      using errcode = '22023';
  end if;

  if v_exists then
    perform set_config('app.audit_reason', 'Cash closure resubmitted', true);

    update public.cash_closures
    set
      expected_amount = v_expected,
      delivered_amount = p_delivered_amount::numeric(12,2),
      status = 'submitted'::public.cash_closure_status,
      observation = v_observation,
      submitted_at = now()
    where id = v_closure_id;
  else
    insert into public.cash_closures (
      collector_id, business_date, expected_amount, delivered_amount,
      status, observation, submitted_at, created_by
    )
    values (
      v_actor, p_business_date, v_expected, p_delivered_amount::numeric(12,2),
      'submitted'::public.cash_closure_status,
      v_observation, now(), v_actor
    )
    returning id into v_closure_id;
  end if;

  return query
  select cc.id, cc.expected_amount, cc.delivered_amount, cc.difference_amount, cc.status
  from public.cash_closures cc
  where cc.id = v_closure_id;
end;
$$;