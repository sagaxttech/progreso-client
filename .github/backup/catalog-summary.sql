-- Catalog summary of the application schemas. The backup workflow runs it against
-- PROD and against the restored copy and requires identical output.
select kind || '=' || total
from (
  select 'tables' as kind, count(*) as total
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
  union all
  select 'rls_enabled_tables', count(*)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and c.relrowsecurity
  union all
  select 'views', count(*)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('v', 'm')
  union all
  select 'functions', count(*)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
  union all
  select 'policies', count(*)
  from pg_policies
  where schemaname in ('public', 'private')
  union all
  select 'triggers', count(*)
  from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and not t.tgisinternal
  union all
  select 'constraints', count(*)
  from pg_constraint k join pg_namespace n on n.oid = k.connamespace
  where n.nspname in ('public', 'private')
  union all
  select 'indexes', count(*)
  from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private')
) summary
order by kind;
