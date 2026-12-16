-- Run once in Supabase: SQL Editor -> New query -> paste -> Run
create table if not exists public.kv (
  key text primary key,
  value jsonb not null
);
alter table public.kv enable row level security;
-- Server must use the SERVICE_ROLE key (Render env SUPABASE_KEY), NOT the anon key.
grant select, insert, update, delete on public.kv to service_role;
