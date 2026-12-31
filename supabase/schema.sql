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
-- Server-side Gmail sync / account deletion use the service role and
-- filter by user_id explicitly; grant explicitly because projects
-- created without automatic Data API grants have no default privileges.
grant select,insert,update,delete on public.applications to service_role;
drop policy if exists "own_select" on public.applications;
create policy "own_select" on public.applications for select to authenticated using((select auth.uid())=user_id);
drop policy if exists "own_insert" on public.applications;
create policy "own_insert" on public.applications for insert to authenticated with check((select auth.uid())=user_id);
drop policy if exists "own_update" on public.applications;
create policy "own_update" on public.applications for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
drop policy if exists "own_delete" on public.applications;
create policy "own_delete" on public.applications for delete to authenticated using((select auth.uid())=user_id);
-- Do not use service-role keys in the browser. Test isolation with two test accounts.

-- =====================================================================
-- Gmail integration (gmail.readonly, metadata only, no message bodies)
-- =====================================================================
-- Security model, honestly stated:
-- * gmail_connections holds ENCRYPTED OAuth tokens (AES-256-GCM, key in
--   server env TOKEN_ENCRYPTION_KEY). The table is in `public` so the
--   service-role PostgREST client can reach it, BUT all privileges are
--   revoked from anon/authenticated/public and RLS is enabled with NO
--   policies, so browser clients (anon key or signed-in user) cannot
--   select/insert/update/delete it at all -- token columns included.
-- * Only the server-side service role (SUPABASE_SERVICE_ROLE_KEY, never
--   NEXT_PUBLIC_, never shipped to the browser) can access it. The
--   service role BYPASSES RLS, so every server query MUST filter by the
--   session-authenticated user_id (lib/gmail/repository.ts does).
-- * All other Gmail tables have own-row RLS for authenticated users;
--   writes happen via the service role in API routes after session auth.

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- One Gmail connection per user; tokens encrypted at rest.
create table if not exists public.gmail_connections(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null unique references auth.users(id) on delete cascade,
 gmail_address text check(gmail_address is null or char_length(gmail_address)<=320),
 encrypted_access_token text not null,
 encrypted_refresh_token text,
 token_expires_at timestamptz,
 scopes text not null default 'https://www.googleapis.com/auth/gmail.readonly',
 connected_at timestamptz not null default now(),
 last_synced_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.gmail_connections enable row level security;
revoke all on public.gmail_connections from public;
revoke all on public.gmail_connections from anon;
revoke all on public.gmail_connections from authenticated;
grant select,insert,update,delete on public.gmail_connections to service_role;
-- Intentionally NO RLS policies: non-service roles get nothing.
drop trigger if exists gmail_connections_set_updated_at on public.gmail_connections;
create trigger gmail_connections_set_updated_at before update on public.gmail_connections
 for each row execute function public.set_updated_at();

-- Per-user Gmail preferences. Auto-apply defaults OFF (always ask first).
create table if not exists public.user_settings(
 user_id uuid primary key references auth.users(id) on delete cascade,
 auto_apply_enabled boolean not null default false,
 auto_apply_threshold numeric(3,2) not null default 0.90
   check(auto_apply_threshold between 0.50 and 1.00),
 retention_days integer not null default 365
   check(retention_days between 30 and 3650),
 lookback_days integer not null default 15
   check(lookback_days in (15, 30, 90)),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.user_settings enable row level security;
revoke all on public.user_settings from anon;
revoke all on public.user_settings from authenticated;
grant select,insert,update on public.user_settings to authenticated;
grant select,insert,update,delete on public.user_settings to service_role;
drop policy if exists "own_select" on public.user_settings;
create policy "own_select" on public.user_settings for select to authenticated using((select auth.uid())=user_id);
drop policy if exists "own_insert" on public.user_settings;
create policy "own_insert" on public.user_settings for insert to authenticated with check((select auth.uid())=user_id);
drop policy if exists "own_update" on public.user_settings;
create policy "own_update" on public.user_settings for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
drop trigger if exists user_settings_set_updated_at on public.user_settings;
create trigger user_settings_set_updated_at before update on public.user_settings
 for each row execute function public.set_updated_at();

-- Metadata-only record of each recruiting email seen. No bodies, ever:
-- sender/subject/truncated snippet + parser output. The unique constraint
-- is the database-level idempotency guarantee for sync.
create table if not exists public.email_events(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 gmail_message_id text not null check(char_length(gmail_message_id) between 1 and 200),
 thread_id text check(thread_id is null or char_length(thread_id)<=200),
 sender text not null default '' check(char_length(sender)<=200),
 subject text not null default '' check(char_length(subject)<=300),
 snippet text not null default '' check(char_length(snippet)<=280),
 received_at timestamptz not null,
 parsed_company text check(parsed_company is null or char_length(parsed_company)<=120),
 parsed_role text check(parsed_role is null or char_length(parsed_role)<=160),
 proposed_status text check(proposed_status is null or proposed_status in('Submitted','Assessment','Interview','Offer','Rejected')),
 parse_confidence numeric(4,3) not null default 0 check(parse_confidence between 0 and 1),
 match_confidence numeric(4,3) check(match_confidence is null or match_confidence between 0 and 1),
 combined_confidence numeric(4,3) not null default 0 check(combined_confidence between 0 and 1),
 application_id uuid references public.applications(id) on delete set null,
 decision text not null default 'record_only'
   check(decision in('auto_apply','suggest','record_only','ignore')),
 source text not null default 'gmail' check(source in('gmail','demo')),
 signals jsonb not null default '[]'::jsonb,
 extracted_date date,
 created_at timestamptz not null default now(),
 unique(user_id, gmail_message_id)
);
create index if not exists email_events_user_received_idx
 on public.email_events(user_id, received_at desc);
create index if not exists email_events_application_idx
 on public.email_events(application_id);
alter table public.email_events enable row level security;
revoke all on public.email_events from anon;
revoke all on public.email_events from authenticated;
-- Users may read and delete their own email metadata; inserts/updates are
-- server-side (service role) only.
grant select,delete on public.email_events to authenticated;
grant select,insert,update,delete on public.email_events to service_role;
drop policy if exists "own_select" on public.email_events;
create policy "own_select" on public.email_events for select to authenticated using((select auth.uid())=user_id);
drop policy if exists "own_delete" on public.email_events;
create policy "own_delete" on public.email_events for delete to authenticated using((select auth.uid())=user_id);

-- Proposed status changes awaiting (or recording) a decision.
-- One suggestion per email event: another idempotency guard.
create table if not exists public.suggested_updates(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 email_event_id uuid not null unique references public.email_events(id) on delete cascade,
 application_id uuid not null references public.applications(id) on delete cascade,
 previous_status text not null check(previous_status in('Interested','Preparing','Submitted','Assessment','Interview','Offer','Rejected','Withdrawn')),
 proposed_status text not null check(proposed_status in('Submitted','Assessment','Interview','Offer','Rejected')),
 confidence numeric(4,3) not null check(confidence between 0 and 1),
 reason text check(reason is null or char_length(reason)<=500),
 status text not null default 'pending'
   check(status in('pending','approved','rejected','auto_applied')),
 created_at timestamptz not null default now(),
 resolved_at timestamptz
);
create index if not exists suggested_updates_user_status_idx
 on public.suggested_updates(user_id, status, created_at desc);
alter table public.suggested_updates enable row level security;
revoke all on public.suggested_updates from anon;
revoke all on public.suggested_updates from authenticated;
-- Read-only for users; approve/reject goes through the API so the status
-- change + activity entry happen together server-side.
grant select on public.suggested_updates to authenticated;
grant select,insert,update,delete on public.suggested_updates to service_role;
drop policy if exists "own_select" on public.suggested_updates;
create policy "own_select" on public.suggested_updates for select to authenticated using((select auth.uid())=user_id);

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

-- Activity timeline. Gmail-sourced rows keep the source message id so
-- every automated/suggested change is traceable to its email.
create table if not exists public.application_activity(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 application_id uuid not null references public.applications(id) on delete cascade,
 email_event_id uuid references public.email_events(id) on delete set null,
 source text not null default 'manual' check(source in('manual','gmail','demo','system')),
 event_type text not null check(char_length(event_type) between 1 and 60),
 from_status text check(from_status is null or from_status in('Interested','Preparing','Submitted','Assessment','Interview','Offer','Rejected','Withdrawn')),
 to_status text check(to_status is null or to_status in('Interested','Preparing','Submitted','Assessment','Interview','Offer','Rejected','Withdrawn')),
 summary text not null check(char_length(summary) between 1 and 400),
 gmail_message_id text check(gmail_message_id is null or char_length(gmail_message_id)<=200),
 created_at timestamptz not null default now()
);
create index if not exists application_activity_user_created_idx
 on public.application_activity(user_id, created_at desc);
create index if not exists application_activity_application_idx
 on public.application_activity(application_id, created_at desc);
alter table public.application_activity enable row level security;
revoke all on public.application_activity from anon;
revoke all on public.application_activity from authenticated;
grant select on public.application_activity to authenticated;
grant select,insert,update,delete on public.application_activity to service_role;
drop policy if exists "own_select" on public.application_activity;
create policy "own_select" on public.application_activity for select to authenticated using((select auth.uid())=user_id);

-- Retention: delete email-event metadata older than each user's
-- retention_days (default 365). Callable by the service role only
-- (e.g. from a scheduled job); the sync route also enforces per-user.
create or replace function public.delete_expired_email_events()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  delete from public.email_events e
  using public.user_settings s
  where s.user_id = e.user_id
    and e.received_at < now() - make_interval(days => s.retention_days);
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;
revoke all on function public.delete_expired_email_events() from public;
revoke all on function public.delete_expired_email_events() from anon;
revoke all on function public.delete_expired_email_events() from authenticated;
grant execute on function public.delete_expired_email_events() to service_role;

-- =====================================================================
-- Security audit events (hardening pass)
-- Service-role only: no browser role can read or write. user_id has no
-- FK on purpose so the trail survives account deletion; rows are
-- anonymised (user_id/ip nulled) when an account is deleted.
-- Metadata must never contain tokens, email content or other PII.
-- =====================================================================
create table if not exists public.security_events(
 id uuid primary key default gen_random_uuid(),
 user_id uuid,
 event text not null check(char_length(event) between 1 and 60),
 ip text check(ip is null or char_length(ip)<=64),
 metadata jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now()
);
create index if not exists security_events_user_created_idx
 on public.security_events(user_id, created_at desc);
create index if not exists security_events_event_created_idx
 on public.security_events(event, created_at desc);
alter table public.security_events enable row level security;
revoke all on public.security_events from public;
revoke all on public.security_events from anon;
revoke all on public.security_events from authenticated;
grant select,insert,update,delete on public.security_events to service_role;
-- Intentionally NO RLS policies: non-service roles get nothing.
