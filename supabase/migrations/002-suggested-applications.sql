-- Oppfolio migration 002: Gmail auto-discovery of applications.
-- Safe to run more than once (idempotent). Run in Supabase SQL Editor.
-- Adds: user_settings.lookback_days (15/30/90, default 15) and the
-- suggested_applications table ("Found in your inbox" suggestions).
-- Nothing is added to a user's tracker until they approve a suggestion.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Lookback window for Gmail sync scans.
alter table public.user_settings
  add column if not exists lookback_days integer not null default 15;
do $$
begin
  alter table public.user_settings
    add constraint user_settings_lookback_days_check
    check (lookback_days in (15, 30, 90));
exception
  when duplicate_object then null;
end;
$$;

-- Discovered application suggestions from unmatched recruiting email.
-- Metadata only (sender/subject/snippet), same contract as email_events.
-- Dismissed/accepted rows are kept so sync never re-suggests a decision
-- the user already made for the same company + role.
create table if not exists public.suggested_applications(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 dedupe_key text not null check(char_length(dedupe_key) between 1 and 240),
 company text not null check(char_length(company) between 1 and 120),
 role text check(role is null or char_length(role)<=160),
 category text not null default 'Other'
   check(category in('Job','Internship','Scholarship','Fellowship','Grant','Competition','Other')),
 inferred_status text not null
   check(inferred_status in('Submitted','Assessment','Interview','Offer','Rejected')),
 confidence numeric(4,3) not null check(confidence between 0 and 1),
 source text not null default 'gmail' check(source in('gmail','demo')),
 latest_email_event_id uuid references public.email_events(id) on delete set null,
 source_gmail_message_id text check(source_gmail_message_id is null or char_length(source_gmail_message_id)<=200),
 source_sender text not null default '' check(char_length(source_sender)<=200),
 source_subject text not null default '' check(char_length(source_subject)<=300),
 source_snippet text not null default '' check(char_length(source_snippet)<=280),
 first_seen_at timestamptz not null,
 last_seen_at timestamptz not null,
 email_count integer not null default 1 check(email_count>=1),
 extracted_date date,
 status text not null default 'pending'
   check(status in('pending','accepted','dismissed')),
 accepted_application_id uuid references public.applications(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 resolved_at timestamptz,
 unique(user_id, source, dedupe_key)
);
create index if not exists suggested_applications_user_status_idx
 on public.suggested_applications(user_id, status, last_seen_at desc);
alter table public.suggested_applications enable row level security;
revoke all on public.suggested_applications from public;
revoke all on public.suggested_applications from anon;
revoke all on public.suggested_applications from authenticated;
-- Read-only for users; approve/dismiss goes through the API so creating
-- the application + activity entry happen together server-side.
grant select on public.suggested_applications to authenticated;
grant select,insert,update,delete on public.suggested_applications to service_role;
drop policy if exists "own_select" on public.suggested_applications;
create policy "own_select" on public.suggested_applications for select to authenticated using((select auth.uid())=user_id);
drop trigger if exists suggested_applications_set_updated_at on public.suggested_applications;
create trigger suggested_applications_set_updated_at before update on public.suggested_applications
 for each row execute function public.set_updated_at();

-- Explicit service-role grants on every table sync touches. Projects
-- created without automatic Data API grants have no default privileges,
-- which previously broke sync on the applications table.
grant select,insert,update,delete on public.applications to service_role;
grant select,insert,update,delete on public.user_settings to service_role;
grant select,insert,update,delete on public.email_events to service_role;
grant select,insert,update,delete on public.suggested_updates to service_role;
grant select,insert,update,delete on public.application_activity to service_role;
