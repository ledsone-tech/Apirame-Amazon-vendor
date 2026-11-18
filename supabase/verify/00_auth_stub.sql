-- Minimal stand-in for the `auth` schema Supabase provides, so that
-- supabase/migrations can be validated on a throwaway local cluster.
-- NOT part of the migrations and NEVER applied to Supabase.
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key default gen_random_uuid());
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;
