-- ============================================================
-- PROGRESO - RENEWED LOANS IN THE CASH CLOSURE
--
-- Field test (PROD, 2026-12-26):
--   * The office's sheet listed a collector's loans of the day at S/ 1,800
--     of capital, but his cash closure showed S/ 1,519 of loans. One of them
--     was a renewal of S/ 400 that only delivered S/ 119 in cash: the other
--     S/ 281 was the balance of the previous loan, carried into the new
--     principal by renew_loan. The closure was right (only cash leaves the
--     box) but nothing on screen explained the difference.
--
-- Rule approved on 2026-12-27:
--   * The expected cash does not change: loans still count the cash that
--     left the box, net of same-day voids.
--   * The loans box also shows the capital lent and the balance carried
--     from renewed loans (capital = cash + carried), and back office gets
--     the list of the day's loans: new or renewal, capital, carried balance
--     and cash delivered.
--       - collector_cash_day_breakdown gets renewed_balance_amount (new last
--         column; the existing ones are unchanged).
--       - collector_cash_day_loans lists every loan disbursement movement.
--         A disbursement voided on its own day is flagged and left out of
--         the totals, like same_day_loan_void_amount does.
--   * admin_update_loan treated a renewal as if it had delivered its whole
--     principal in cash: every edit wrote disbursed_amount = principal, and a
--     principal change wrote that principal into the disbursement movement,
--     inflating the closure by the carried balance. It now keeps the carried
--     balance, fixed by renew_loan: carried = principal - disbursement
--     movement, cash = new principal - carried. A principal at or below the
--     carried balance is rejected (the movement must stay above zero and
--     ledger rows are never deleted), and a renewal that delivered no cash
--     cannot change its principal. resolve_edit_loan_request calls this
--     function, so collector requests follow the same rule.
--
-- PROD check (read-only, 2026-12-27): 108 renewals (92 active, 14 renewed,
-- 2 voided). Each one has exactly one disbursement movement and its
-- disbursed_amount equals that movement. Only two voided renewals had a
-- carried balance different from the previous loan's balance, so no active
-- renewal needs a repair.
--
-- Known limits:
--   * A renewal whose principal equals the previous balance delivers no
--     cash, so it has no movement: it is neither listed nor counted in the
--     capital line. PROD has none.
--   * Both views are security_invoker. Under a collector's RLS, a loan of a
--     customer later moved to another portfolio is hidden, so its row shows
--     no name and no carried balance. Cash figures are unaffected, and the
--     list is only loaded by back office.
--
-- Rollback: drop collector_cash_day_loans; drop collector_cash_day_breakdown
-- and re-create it from 20261211032139_cash_void_original_day.sql with its
-- grant (create or replace cannot remove a column); re-create
-- admin_update_loan with disbursed_amount and the movement amount set to
-- p_principal (the previous body, otherwise identical).
-- ============================================================


-- ============================================================
-- 1. Breakdown view (existing columns unchanged, one new at the end)
-- ============================================================

-- Both new joins match at most one row per movement (a loan's primary key and
-- the unique reversal_of_id), so the existing sums do not change.
create or replace view public.collector_cash_day_breakdown
with (security_invoker = true)
as
select
  cm.collector_id,
  cm.business_date,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'opening_float'
      and cm.direction = 'inflow'::public.cash_direction
  ), 0)::numeric(12,2) as opening_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'allowance'
      and cm.direction = 'inflow'::public.cash_direction
  ), 0)::numeric(12,2) as allowance_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'collection'
      and cm.direction = 'inflow'::public.cash_direction
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'cash'
  ), 0)::numeric(12,2) as cash_collected_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'collection'
      and cm.direction = 'inflow'::public.cash_direction
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'yape'
  ), 0)::numeric(12,2) as yape_collected_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'collection'
      and cm.direction = 'inflow'::public.cash_direction
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'plin'
  ), 0)::numeric(12,2) as plin_collected_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'collection'
      and cm.direction = 'inflow'::public.cash_direction
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'transfer'
  ), 0)::numeric(12,2) as transfer_collected_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'payment_void'
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'cash'
  ), 0)::numeric(12,2) as voided_cash_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'loan_disbursement'
      and cm.direction = 'outflow'::public.cash_direction
  ), 0)::numeric(12,2) as loan_disbursement_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'operating_expense'
      and cm.direction = 'outflow'::public.cash_direction
  ), 0)::numeric(12,2) as operating_expense_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'payment_void'
      and lower(btrim(coalesce(cm.payment_method, ''))) = 'cash'
      and original.business_date = cm.business_date
  ), 0)::numeric(12,2) as same_day_voided_cash_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'payment_void'
      and lower(btrim(coalesce(cm.payment_method, ''))) in ('yape', 'plin', 'transfer')
      and original.business_date = cm.business_date
  ), 0)::numeric(12,2) as same_day_voided_digital_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'loan_void'
      and cm.direction = 'inflow'::public.cash_direction
  ), 0)::numeric(12,2) as loan_void_amount,

  coalesce(sum(cm.amount) filter (
    where cm.movement_type = 'loan_void'
      and cm.direction = 'inflow'::public.cash_direction
      and original.business_date = cm.business_date
  ), 0)::numeric(12,2) as same_day_loan_void_amount,

  -- Balance of the previous loan carried into renewals disbursed that day:
  -- part of their capital that never left the box. Renewals voided on the
  -- same day are left out, like their cash in same_day_loan_void_amount.
  coalesce(sum(greatest(renewed_loan.principal_amount - cm.amount, 0)) filter (
    where cm.movement_type = 'loan_disbursement'
      and cm.direction = 'outflow'::public.cash_direction
      and renewed_loan.id is not null
      and (
        disbursement_void.id is null
        or disbursement_void.business_date <> cm.business_date
      )
  ), 0)::numeric(12,2) as renewed_balance_amount

from public.cash_movements cm
left join public.cash_movements original
  on original.id = cm.reversal_of_id
left join public.loans renewed_loan
  on renewed_loan.id = cm.loan_id
  and cm.movement_type = 'loan_disbursement'
  and renewed_loan.previous_loan_id is not null
left join public.cash_movements disbursement_void
  on disbursement_void.reversal_of_id = cm.id
  and disbursement_void.movement_type = 'loan_void'
group by cm.collector_id, cm.business_date;

grant select
on public.collector_cash_day_breakdown
to authenticated;


-- ============================================================
-- 2. Loans of a cash day
-- ============================================================

-- One row per loan disbursement. Totals of the rows not voided on the same
-- day equal loan_disbursement_amount - same_day_loan_void_amount (cash) and
-- renewed_balance_amount (carried) of the breakdown view.
create view public.collector_cash_day_loans
with (security_invoker = true)
as
select
  cm.collector_id,
  cm.business_date,
  cm.id as movement_id,
  cm.loan_id,
  coalesce(cm.customer_id, l.customer_id) as customer_id,
  c.full_name as customer_name,
  (l.previous_loan_id is not null) as is_renewal,
  l.principal_amount,
  cm.amount as cash_amount,
  (
    case
      when l.previous_loan_id is not null
        then greatest(l.principal_amount - cm.amount, 0)
      else 0
    end
  )::numeric(12,2) as renewed_balance_amount,
  (
    reversal.id is not null
    and reversal.business_date = cm.business_date
  ) as voided_same_day,
  l.status as loan_status,
  cm.occurred_at
from public.cash_movements cm
left join public.loans l
  on l.id = cm.loan_id
left join public.customers c
  on c.id = coalesce(cm.customer_id, l.customer_id)
left join public.cash_movements reversal
  on reversal.reversal_of_id = cm.id
  and reversal.movement_type = 'loan_void'
where cm.movement_type = 'loan_disbursement'
  and cm.direction = 'outflow'::public.cash_direction;

comment on view public.collector_cash_day_loans is
  'Loan disbursements per collector and cash day: capital, balance carried from the renewed loan and cash delivered.';

revoke all
on table public.collector_cash_day_loans
from anon, authenticated;

grant select
on table public.collector_cash_day_loans
to authenticated;


-- ============================================================
-- 3. admin_update_loan: a renewal keeps its carried balance
-- ============================================================

-- Same body as the current definition (permission line first, start date
-- checks, disbursement booked on the start date) except for the lines that
-- read and keep the balance carried by a renewal.
create or replace function public.admin_update_loan(
  p_loan_id uuid,
  p_principal numeric,
  p_interest_rate numeric,
  p_frequency public.loan_frequency,
  p_installment_count integer,
  p_started_on date,
  p_reason text
)
returns table (
  id uuid,
  customer_id uuid,
  principal_amount numeric(12,2),
  interest_rate_percent numeric(7,4),
  total_amount numeric(12,2),
  disbursed_amount numeric(12,2),
  installment_count smallint,
  frequency public.loan_frequency,
  started_on date,
  first_due_on date,
  status public.loan_status,
  created_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_role public.app_role;
  v_reason text;

  v_status public.loan_status;
  v_old_principal numeric(12,2);
  v_old_installment_count smallint;
  v_previous_loan_id uuid;
  v_principal_changed boolean;

  v_total numeric(12,2);
  v_base_installment numeric(12,2);
  v_installment_amount numeric(12,2);
  v_first_due_on date;
  v_due_date date;
  v_active_installment_count integer;

  v_disbursement_count integer;
  v_disbursement_id uuid;
  v_disbursement_collector_id uuid;
  v_disbursement_business_date date;
  v_disbursement_amount numeric(12,2);
  v_carried numeric(12,2);
  v_disbursed numeric(12,2);
  v_superseded_at timestamptz;
begin
  perform private.require_back_office_permission('loans.update');
  v_actor := auth.uid();

  if v_actor is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select private.current_app_role()
  into v_role;

  if v_role not in (
    'admin'::public.app_role,
    'supervisor'::public.app_role
  ) then
    raise exception 'Only administrators or supervisors may update loans'
      using errcode = '42501';
  end if;

  if p_loan_id is null then
    raise exception 'Loan is required'
      using errcode = '22023';
  end if;

  if p_principal is null or p_principal <= 0 then
    raise exception 'Principal must be greater than zero'
      using errcode = '22023';
  end if;

  if p_principal <> round(p_principal, 2) then
    raise exception 'Principal may contain at most two decimals'
      using errcode = '22023';
  end if;

  if p_interest_rate is null or p_interest_rate < 0 then
    raise exception 'Interest rate cannot be negative'
      using errcode = '22023';
  end if;

  if p_interest_rate <> round(p_interest_rate, 4) then
    raise exception 'Interest rate may contain at most four decimals'
      using errcode = '22023';
  end if;

  if p_frequency is null then
    raise exception 'Loan frequency is required'
      using errcode = '22023';
  end if;

  if p_installment_count is null
    or p_installment_count <= 0
    or p_installment_count > 32767
  then
    raise exception 'Invalid installment count'
      using errcode = '22023';
  end if;

  if p_started_on is null then
    raise exception 'Loan start date is required'
      using errcode = '22023';
  end if;

  if p_started_on > (now() at time zone 'America/Lima')::date then
    raise exception 'Loan start date cannot be in the future'
      using errcode = '22023';
  end if;

  v_reason := nullif(btrim(p_reason), '');

  if v_reason is null then
    raise exception 'Update reason is required'
      using errcode = '22023';
  end if;

  select
    l.status,
    l.principal_amount,
    l.installment_count,
    l.previous_loan_id
  into
    v_status,
    v_old_principal,
    v_old_installment_count,
    v_previous_loan_id
  from public.loans l
  where l.id = p_loan_id
  for update;

  if not found then
    raise exception 'Loan not found'
      using errcode = '22023';
  end if;

  if v_status <> 'active'::public.loan_status then
    raise exception 'Only active loans may be updated'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.payments p
    where p.loan_id = p_loan_id
      and p.status = 'posted'::public.payment_status
  ) then
    raise exception 'Loans with posted payments cannot be updated'
      using errcode = '22023';
  end if;

  v_first_due_on := p_started_on;

  if p_frequency = 'daily'::public.loan_frequency then
    while extract(isodow from v_first_due_on) = 7
    loop
      v_first_due_on := v_first_due_on + 1;
    end loop;
  end if;

  v_total := round(
    p_principal + (p_principal * p_interest_rate / 100),
    2
  )::numeric(12,2);

  v_base_installment := round(
    v_total / p_installment_count,
    2
  )::numeric(12,2);

  v_installment_amount := (
    v_total - (v_base_installment * (p_installment_count - 1))
  )::numeric(12,2);

  if v_base_installment <= 0 or v_installment_amount <= 0 then
    raise exception 'Installment amounts must be greater than zero'
      using errcode = '22023';
  end if;

  perform i.id
  from public.installments i
  where i.loan_id = p_loan_id
    and i.superseded_at is null
  for update;

  select count(*)::integer
  into v_active_installment_count
  from public.installments i
  where i.loan_id = p_loan_id
    and i.superseded_at is null;

  if v_active_installment_count <> v_old_installment_count then
    raise exception 'Loan active schedule is inconsistent'
      using errcode = '22023';
  end if;

  v_principal_changed := p_principal::numeric(12,2) <> v_old_principal;

  -- A renewal only delivered its principal minus the balance it carried from
  -- the previous loan (renew_loan). Its disbursement movement holds that cash.
  if v_principal_changed or v_previous_loan_id is not null then
    select count(*)::integer
    into v_disbursement_count
    from public.cash_movements cm
    where cm.loan_id = p_loan_id
      and cm.direction = 'outflow'::public.cash_direction
      and cm.movement_type = 'loan_disbursement';

    if v_disbursement_count > 1 then
      raise exception 'Loan disbursement cash movement is inconsistent'
        using errcode = '22023';
    end if;

    if v_disbursement_count = 1 then
      select
        cm.id,
        cm.collector_id,
        cm.business_date,
        cm.amount
      into
        v_disbursement_id,
        v_disbursement_collector_id,
        v_disbursement_business_date,
        v_disbursement_amount
      from public.cash_movements cm
      where cm.loan_id = p_loan_id
        and cm.direction = 'outflow'::public.cash_direction
        and cm.movement_type = 'loan_disbursement'
      for update;
    end if;
  end if;

  v_carried := case
    when v_previous_loan_id is null then 0
    when v_disbursement_id is null then v_old_principal
    else greatest(v_old_principal - v_disbursement_amount, 0)
  end;

  v_disbursed := (p_principal::numeric(12,2) - v_carried)::numeric(12,2);

  if v_principal_changed then
    if v_disbursement_id is null then
      if v_previous_loan_id is not null then
        raise exception 'A renewal without cash disbursement cannot change its principal'
          using errcode = '22023';
      end if;

      raise exception 'Loan disbursement cash movement is inconsistent'
        using errcode = '22023';
    end if;

    if v_disbursed <= 0 then
      raise exception 'Principal must be greater than the balance carried from the previous loan'
        using errcode = '22023';
    end if;

    perform cc.id
    from public.cash_closures cc
    where cc.collector_id = v_disbursement_collector_id
      and cc.business_date = v_disbursement_business_date
    for update;

    if found then
      raise exception 'Principal cannot change after its cash closure exists'
        using errcode = '22023';
    end if;
  end if;

  perform set_config('app.audit_reason', v_reason, true);
  v_superseded_at := clock_timestamp();

  update public.installments
  set
    superseded_at = v_superseded_at,
    superseded_by = v_actor,
    supersession_reason = v_reason
  where loan_id = p_loan_id
    and superseded_at is null;

  update public.loans
  set
    principal_amount = p_principal::numeric(12,2),
    interest_rate_percent = p_interest_rate::numeric(7,4),
    total_amount = v_total,
    disbursed_amount = v_disbursed,
    installment_count = p_installment_count::smallint,
    frequency = p_frequency,
    started_on = p_started_on,
    first_due_on = v_first_due_on
  where public.loans.id = p_loan_id;

  v_due_date := v_first_due_on;

  for v_installment_number in 1..p_installment_count
  loop
    if v_installment_number = p_installment_count then
      v_installment_amount := (
        v_total - (v_base_installment * (p_installment_count - 1))
      )::numeric(12,2);
    else
      v_installment_amount := v_base_installment;
    end if;

    insert into public.installments (
      loan_id,
      installment_number,
      due_date,
      scheduled_amount
    )
    values (
      p_loan_id,
      v_installment_number::smallint,
      v_due_date,
      v_installment_amount
    );

    if p_frequency = 'daily'::public.loan_frequency then
      v_due_date := v_due_date + 1;

      while extract(isodow from v_due_date) = 7
      loop
        v_due_date := v_due_date + 1;
      end loop;
    elsif p_frequency = 'weekly'::public.loan_frequency then
      v_due_date := v_due_date + 7;
    elsif p_frequency = 'monthly'::public.loan_frequency then
      v_due_date := (
        v_first_due_on + make_interval(months => v_installment_number)
      )::date;
    end if;
  end loop;

  if v_principal_changed then
    update public.cash_movements
    set amount = v_disbursed
    where public.cash_movements.id = v_disbursement_id;
  end if;

  -- The disbursement belongs to the cash day of the start date.
  update public.cash_movements cm
  set business_date = p_started_on
  where cm.loan_id = p_loan_id
    and cm.movement_type = 'loan_disbursement'
    and cm.business_date <> p_started_on;

  return query
  select
    l.id,
    l.customer_id,
    l.principal_amount,
    l.interest_rate_percent,
    l.total_amount,
    l.disbursed_amount,
    l.installment_count,
    l.frequency,
    l.started_on,
    l.first_due_on,
    l.status,
    l.created_at
  from public.loans l
  where l.id = p_loan_id;
end;
$$;
