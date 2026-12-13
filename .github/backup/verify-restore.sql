-- Integrity checks run on the restored copy of a PROD backup.
-- Errors only name constraints or objects, never row values, because the Actions
-- logs of this repository are public.

-- Rows were loaded with session_replication_role = replica, so foreign keys were not
-- checked during the load. Check every foreign key of the application and Auth schemas.
do $$
declare
  fk record;
  join_condition text;
  not_null_condition text;
  orphans bigint;
  failures text[] := '{}';
begin
  for fk in
    select
      k.conname,
      k.conrelid::regclass as child_table,
      k.confrelid::regclass as parent_table,
      array(select quote_ident(a.attname)
            from unnest(k.conkey) with ordinality as cols(attnum, ord)
            join pg_attribute a on a.attrelid = k.conrelid and a.attnum = cols.attnum
            order by cols.ord) as child_columns,
      array(select quote_ident(a.attname)
            from unnest(k.confkey) with ordinality as cols(attnum, ord)
            join pg_attribute a on a.attrelid = k.confrelid and a.attnum = cols.attnum
            order by cols.ord) as parent_columns
    from pg_constraint k
    join pg_namespace n on n.oid = k.connamespace
    where k.contype = 'f' and n.nspname in ('public', 'private', 'auth')
  loop
    select string_agg(format('p.%s = c.%s', fk.parent_columns[i], fk.child_columns[i]), ' and '),
           string_agg(format('c.%s is not null', fk.child_columns[i]), ' and ')
      into join_condition, not_null_condition
    from generate_subscripts(fk.child_columns, 1) as i;

    execute format(
      'select count(*) from %s c where %s and not exists (select 1 from %s p where %s)',
      fk.child_table, not_null_condition, fk.parent_table, join_condition
    ) into orphans;

    if orphans > 0 then
      failures := failures || format('%s on %s', fk.conname, fk.child_table);
    end if;
  end loop;

  if cardinality(failures) > 0 then
    raise exception 'Foreign keys with orphan rows: %', array_to_string(failures, ', ');
  end if;
end;
$$;

-- Every profile must keep its Auth identity (same UUID), or users cannot log in.
do $$
begin
  if exists (
    select 1 from public.profiles p
    where not exists (select 1 from auth.users u where u.id = p.id)
  ) then
    raise exception 'Profiles without a matching auth.users row';
  end if;

  if not exists (select 1 from public.profiles where role = 'admin' and active) then
    raise exception 'No active admin profile was restored';
  end if;
end;
$$;

-- The financial views must still compile and run over the restored data.
select count(*) from public.installment_balances;
select count(*) from public.customer_financial_status;
select count(*) from public.collector_cash_day_breakdown;
