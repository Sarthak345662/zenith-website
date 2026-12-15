-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run
create table if not exists kv (
  key text primary key,
  value jsonb not null
);
alter table kv enable row level security;  -- no policies = only the service_role key (used by the server) can access it
