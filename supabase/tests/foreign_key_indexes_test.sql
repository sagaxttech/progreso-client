begin;

create extension if not exists pgtap with schema extensions;

select plan(3);

-- Every foreign key in public and private must have a valid covering index on its referencing
-- columns (matching Supabase Performance Advisor lint 0001_unindexed_foreign_keys).

select is(
  (
    select coalesce(
      array_agg(format('%I.%I.%I', n.nspname, cls.relname, c.conname) order by n.nspname, cls.relname, c.conname),
      array[]::text[]
    )
    from pg_constraint c
    join pg_class cls on cls.oid = c.conrelid
    join pg_namespace n on n.oid = cls.relnamespace
    where c.contype = 'f'
      and n.nspname in ('public', 'private')
      and not exists (
        select 1
        from pg_index i
        where i.indrelid = c.conrelid
          and i.indisvalid
          and (i.indkey::smallint[])[0:cardinality(c.conkey) - 1] = c.conkey
      )
  ),
  array[]::text[],
  'Every foreign key in public and private schemas has a covering leading-column index'
);

select is(
  (
    select count(*)
    from (
      values
        ('private', 'access_control_audit_log_actor_id_idx'),
        ('private', 'access_role_permissions_granted_by_idx'),
        ('private', 'access_role_permissions_permission_code_idx'),
        ('private', 'access_roles_created_by_idx'),
        ('private', 'profile_access_roles_assigned_by_idx'),
        ('public', 'cash_allowance_requests_requested_by_idx'),
        ('public', 'cash_allowance_requests_reviewed_by_idx'),
        ('public', 'cash_closures_created_by_idx'),
        ('public', 'cash_closures_validated_by_idx'),
        ('public', 'cash_expenses_requested_by_idx'),
        ('public', 'cash_expenses_reviewed_by_idx'),
        ('public', 'cash_movements_created_by_idx'),
        ('public', 'cash_movements_customer_id_idx'),
        ('public', 'correction_requests_handled_by_idx'),
        ('public', 'correction_requests_payment_id_idx'),
        ('public', 'customers_created_by_idx'),
        ('public', 'installments_superseded_by_idx'),
        ('public', 'loans_created_by_idx'),
        ('public', 'payments_created_by_idx'),
        ('public', 'payments_voided_by_idx')
    ) as expected(schema_name, index_name)
    join pg_namespace n on n.nspname = expected.schema_name
    join pg_class idx_cls on idx_cls.relnamespace = n.oid and idx_cls.relname = expected.index_name
    join pg_index i on i.indexrelid = idx_cls.oid
    where i.indisvalid
      and i.indpred is null
  ),
  20::bigint,
  'All 20 advisor-flagged foreign key columns have non-partial valid btree indexes'
);

select ok(
  exists (
    select 1
    from pg_index i
    join pg_class idx_cls on idx_cls.oid = i.indexrelid
    join pg_namespace n on n.oid = idx_cls.relnamespace
    where n.nspname = 'private'
      and idx_cls.relname = 'access_control_audit_log_actor_id_idx'
      and i.indisvalid
  ),
  'Private RBAC audit foreign key index is present and valid'
);

select * from finish();

rollback;
