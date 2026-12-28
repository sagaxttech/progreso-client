-- ============================================================
-- PROGRESO - VOID A CASH OPENING FLOAT
--
-- Field case (PROD, 2026-12-27):
--   * An opening float of S/ 1,500 was registered by mistake for a collector
--     on a Sunday. Back office could register openings but not undo one, so
--     the expected cash of that day stayed inflated until the movement was
--     re-typed by hand.
--
-- Rules approved on 2026-12-27:
--   * Back office with the permission `cash_closure.validate` (the system
--     administrator and the default supervisor role) voids the opening float
--     of a collector's cash day: `void_cash_opening(p_collector_id,
--     p_business_date, p_reason)`.
--   * Nothing is deleted. The movement keeps its amount, author and notes
--     and is re-typed to `opening_float_voided`, a type no sum reads, so the
--     expected cash drops at once. `register_cash_opening` only looks for
--     `opening_float`, so the correct opening can be registered afterwards.
--   * The reason (5 to 1000 characters) and the actor are kept in
--     private.audit_log, like every other void.
--   * A validated cash day is immutable (FIN-001): the RPC refuses it, and
--     the ledger trigger would refuse the update anyway.
--   * `cash_closures.expected_amount` is not touched: it is the snapshot of
--     a submission, `validate_cash_closure` recomputes it and the screens
--     read the expected cash live.
--   * Auditoría lists every opening as `cash_opening_registered` (with the
--     amount it was registered with) and its void as `cash_opening_voided`.
--     `admin_list_audit_events` is patched from its current definition, like
--     20261227011500_operating_expenses_replace_allowances.sql.
--
-- Rollback: drop public.void_cash_opening; re-create admin_list_audit_events
-- from 20261208043457_search_normalization.sql and re-apply section 5 of
-- 20261227011500_operating_expenses_replace_allowances.sql; a voided opening
-- is restored by setting movement_type back to 'opening_float' (its
-- private.audit_log row keeps the old values).
-- ============================================================


-- ============================================================
-- 1. Void the opening float of a cash day
-- ============================================================

create or replace function public.void_cash_opening(
  p_collector_id uuid,
  p_business_date date,
  p_reason text
)
returns table (
  voided_amount numeric(12,2),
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
  v_reason text := btrim(p_reason);
  v_closure_status public.cash_closure_status;
  v_voided_count integer;
  v_voided_amount numeric(12,2);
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
    raise exception 'Only administrators or supervisors may void an opening float'
      using errcode = '42501';
  end if;

  if p_collector_id is null then
    raise exception 'Collector is required'
      using errcode = '22023';
  end if;

  if p_business_date is null then
    raise exception 'Business date is required'
      using errcode = '22023';
  end if;

  if v_reason is null or char_length(v_reason) not between 5 and 1000 then
    raise exception 'Void reason must contain between 5 and 1000 characters'
      using errcode = '22023';
  end if;

  -- Same lock as register_cash_opening and validate_cash_closure: the day
  -- cannot be validated while its opening is being voided.
  select cc.status into v_closure_status
  from public.cash_closures cc
  where cc.collector_id = p_collector_id
    and cc.business_date = p_business_date
  for update;

  if found and v_closure_status = 'validated'::public.cash_closure_status then
    raise exception 'Cannot void an opening once the cash closure has been validated'
      using errcode = '22023';
  end if;

  perform set_config('app.audit_reason', v_reason, true);

  -- A concurrent void of the same day waits for this one and then finds
  -- nothing left to void.
  with voided as (
    update public.cash_movements cm
    set movement_type = 'opening_float_voided'
    where cm.collector_id = p_collector_id
      and cm.business_date = p_business_date
      and cm.movement_type = 'opening_float'
      and cm.direction = 'inflow'::public.cash_direction
    returning cm.amount
  )
  select count(*)::integer, coalesce(sum(voided.amount), 0)::numeric(12,2)
  into v_voided_count, v_voided_amount
  from voided;

  if v_voided_count = 0 then
    raise exception 'No opening float registered for this collector and date'
      using errcode = '22023';
  end if;

  return query
  select
    v_voided_amount,
    private.collector_expected_cash(p_collector_id, p_business_date);
end;
$function$;

revoke all on function public.void_cash_opening(uuid, date, text)
  from public, anon, service_role;

grant execute on function public.void_cash_opening(uuid, date, text)
  to authenticated;

comment on function public.void_cash_opening(uuid, date, text) is
  'Voids the opening float of a collector''s cash day: the movement is re-typed to opening_float_voided, never deleted. Requires cash_closure.validate and a reason.';


-- ============================================================
-- 2. Auditoría lists openings and their voids
-- ============================================================

-- An opening only showed up in Auditoría through a later change of its
-- movement, as a generic "movement updated". Its registration becomes an
-- event of its own, with the values it had before any change, and its void
-- gets its own action. Both anchors are single lines, so the patch works
-- whatever line ending the stored definition has.
do $patch$
declare
  v_oid regprocedure := to_regprocedure(
    'public.admin_list_audit_events(date,date,text,uuid,text,integer,integer)'
  );
  v_action_anchor constant text :=
    $anchor$when 'cash_movements' then 'cash_movement_updated'$anchor$;
  v_branch_anchor constant text := $anchor$'audit:' || a.id::text,$anchor$;
  v_definition text;
  v_patched text;
begin
  if v_oid is null then
    raise exception 'Cannot audit cash openings: admin_list_audit_events does not exist';
  end if;

  v_definition := pg_get_functiondef(v_oid);

  -- Already patched: keep the migration idempotent.
  if position('cash_opening_voided' in v_definition) > 0 then
    return;
  end if;

  if array_length(string_to_array(v_definition, v_action_anchor), 1) <> 2
     or array_length(string_to_array(v_definition, v_branch_anchor), 1) <> 2
  then
    raise exception 'Cannot audit cash openings: admin_list_audit_events must name cash movement updates and audit rows exactly once';
  end if;

  v_patched := replace(
    v_definition,
    v_action_anchor,
    replace(
      $replacement$when 'cash_movements' then case
          when a.old_data ->> 'movement_type' = 'opening_float'
            and a.new_data ->> 'movement_type' = 'opening_float_voided'
            then 'cash_opening_voided'
          else 'cash_movement_updated'
        end$replacement$,
      E'\r',
      ''
    )
  );

  -- The opening branch goes right before the audit_log branch.
  v_patched := replace(
    v_patched,
    v_branch_anchor,
    replace(
      $replacement$'cash_movements:' || cm.id::text || ':created',
      cm.created_at,
      'cash',
      'cash_opening_registered',
      'cash_movements',
      cm.id,
      cm.created_by,
      null,
      null,
      collector.full_name,
      (opening.data ->> 'amount')::numeric,
      null,
      null,
      jsonb_strip_nulls(jsonb_build_object(
        'amount', opening.data -> 'amount',
        'business_date', opening.data -> 'business_date',
        'collector_id', opening.data -> 'collector_id',
        'notes', opening.data -> 'notes'
      )),
      1
    from public.cash_movements cm
    left join public.profiles collector on collector.id = cm.collector_id
    left join lateral (
      select a.old_data
      from private.audit_log a
      where a.table_name = 'cash_movements' and a.row_id = cm.id and a.action = 'UPDATE'
      order by a.id
      limit 1
    ) first_change on true
    cross join lateral (
      select coalesce(first_change.old_data, to_jsonb(cm)) as data
    ) opening
    where cm.movement_type in ('opening_float', 'opening_float_voided')
      and cm.created_at >= v_from and cm.created_at < v_to

    union all
    select
      'audit:' || a.id::text,$replacement$,
      E'\r',
      ''
    )
  );

  execute v_patched;
end;
$patch$;
