begin;

select plan(1);

select ok(
  exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'cash_expenses'
  ),
  'cash_expenses is included in the Supabase Realtime publication'
);

select * from finish();

rollback;
