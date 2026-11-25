-- Run in a fresh Supabase project's SQL Editor before testing.
create extension if not exists pgcrypto;
create table if not exists public.applications(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 title text not null check(char_length(title) between 1 and 120),
 organization text not null check(char_length(organization) between 1 and 120),
 category text not null check(category in('Job','Internship','Scholarship','Fellowship','Grant','Competition','Other')),
 status text not null default 'Interested' check(status in('Interested','Preparing','Submitted','Assessment','Interview','Offer','Rejected','Withdrawn')),
 deadline date,
 next_action text check(next_action is null or char_length(next_action)<=240),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists applications_user_created_idx on public.applications(user_id,created_at desc);
alter table public.applications enable row level security;
revoke all on public.applications from anon;
revoke all on public.applications from authenticated;
grant select,insert,update,delete on public.applications to authenticated;
drop policy if exists "own_select" on public.applications;
create policy "own_select" on public.applications for select to authenticated using((select auth.uid())=user_id);
drop policy if exists "own_insert" on public.applications;
create policy "own_insert" on public.applications for insert to authenticated with check((select auth.uid())=user_id);
drop policy if exists "own_update" on public.applications;
create policy "own_update" on public.applications for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
drop policy if exists "own_delete" on public.applications;
create policy "own_delete" on public.applications for delete to authenticated using((select auth.uid())=user_id);
-- Do not use service-role keys in the browser. Test isolation with two test accounts.
