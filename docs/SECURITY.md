# Oppfolio — security runbook

_Last updated: 31 December 2026. Status: development build, local-only branch
(`redesign/ui-v2-gmail`), **not production-ready and not independently
audited**. This runbook describes the intended controls and the operational
procedures around them. Where a control was implemented in code during the
current hardening pass but has not yet been verified against a live
deployment, it says so — treat "implemented in code, verify live" as
unproven until the verification step has actually been run and recorded.
Companion documents: [`SECURITY-CHECKLIST.md`](SECURITY-CHECKLIST.md)
(OWASP ASVS-mapped status), [`../PRIVACY-DATA-MAP.md`](../PRIVACY-DATA-MAP.md)
(what data exists and why), [`MOBILE-LAUNCH.md`](MOBILE-LAUNCH.md) (store and
Google verification constraints)._

## 1. Architecture and trust boundaries

```
┌────────────────────────────┐        ┌──────────────────────────────────┐
│ Browser / future mobile app│  HTTPS │ Next.js server (route handlers,  │
│                            │───────▶│ server components)               │
│ - Supabase session (anon   │        │ - session auth on every API route│
│   key + user JWT)          │        │ - service-role client (bypasses  │
│ - NO Google tokens, ever   │        │   RLS; queries scoped by user_id)│
│ - NO server secrets, ever  │        │ - Gmail OAuth + sync             │
└─────────────┬──────────────┘        │ - token encryption/decryption    │
              │ anon key + JWT        └───────┬──────────────┬───────────┘
              │ (RLS enforced)                │ service role │ OAuth / Gmail API
              ▼                               ▼              ▼
        ┌──────────────────────────────────────────┐   ┌──────────────────┐
        │ Supabase Postgres + Auth                 │   │ Google           │
        │ - RLS own-row policies on user tables    │   │ - gmail.readonly │
        │ - gmail_connections: no client access    │   │   (restricted    │
        │   at all (revoked + RLS, no policies)    │   │   scope)         │
        │ - encrypted OAuth tokens at rest         │   │                  │
        └──────────────────────────────────────────┘   └──────────────────┘
```

Trust boundaries and the rules that hold at each:

1. **Browser ↔ Next.js server.** The browser is untrusted. It holds only the
   Supabase anon/publishable key (public by design) and the user's own
   Supabase session. It must never receive Google access/refresh tokens, the
   service-role key, the Google client secret, or the token-encryption key —
   not in HTML, JSON responses, `NEXT_PUBLIC_` variables, logs shipped to the
   client, or mobile app bundles. Every API route authenticates the session
   server-side and derives `user_id` from that session, never from a
   client-supplied parameter.
2. **Next.js server ↔ Supabase.** Two distinct paths:
   - *User path:* anon key + user JWT. PostgreSQL Row Level Security (RLS) is
     the access boundary — own-row policies (`auth.uid() = user_id`) on
     `applications`, `user_settings`, `email_events`, `suggested_updates`,
     `application_activity` (see `supabase/schema.sql`).
   - *Service path:* `SUPABASE_SERVICE_ROLE_KEY` **bypasses RLS entirely**.
     It exists because `gmail_connections` (encrypted tokens) must be
     unreachable by any client role, and because sync writes server-derived
     rows. Every service-role query **must** filter by the
     session-authenticated `user_id`; a missing filter is a cross-user data
     breach, not a bug of degree. Service-role code must never be imported
     into client components.
3. **Next.js server ↔ Google.** OAuth 2.0 authorization-code flow, server-side
   only, single restricted scope
   `https://www.googleapis.com/auth/gmail.readonly`. Oppfolio cannot
   send, modify, or delete mail. Nothing broader is ever requested (never
   `gmail.modify`, never full mailbox access). Until Google restricted-scope
   verification **and** the annual CASA security assessment are complete,
   this only works for ≤100 allowlisted test users (see
   `MOBILE-LAUNCH.md`).
4. **Metadata-only storage.** Sync reads message content transiently on the
   server to classify application-related mail, but persists only metadata:
   message/thread ID, sender, subject, date, truncated snippet, parser output
   (`email_events`). Full bodies and attachments are never stored. Subjects
   and snippets can still be sensitive (they may incidentally reveal
   health or other special-category information) — treat them as personal
   data with short retention, and never log them.
5. **Ask-first by default.** A matched email becomes a *suggested* update.
   No application status changes until the user accepts, unless the user has
   explicitly opted in to auto-apply for high-confidence matches (off by
   default, `user_settings.auto_apply_enabled`).

**Worst case to design around:** a leaked Google refresh token (or the
encryption key plus the database) gives read access to a user's *entire
mailbox*, far beyond application email. Token protection, revocation speed,
and breach playbooks below exist because of this.

## 2. Secret inventory

| Secret | Where it lives | Who/what may read it | If leaked |
|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Server env / secret manager only | Next.js server process | Full DB access bypassing RLS, incl. encrypted tokens → playbook 5.4 |
| `TOKEN_ENCRYPTION_KEY` (+ previous keys during rotation) | Server env / secret manager only | Next.js server process | With DB access, decrypts all stored Google tokens → playbook 5.3 |
| `GOOGLE_CLIENT_SECRET` | Server env / secret manager only | Next.js server process | OAuth client impersonation (still needs user consent / existing tokens) → playbook 5.5 |
| Google refresh tokens (per user) | `gmail_connections`, AES-256-GCM encrypted at rest | Server only, decrypted in memory during sync | Read access to that user's mailbox → playbook 5.1 |
| Google access tokens (per user) | Server memory / encrypted column, short-lived | Server only | Mailbox read until expiry (~1h) → playbook 5.1 |
| Supabase user passwords | Supabase Auth (hashed by Supabase) | Nobody (hashes only) | Credential stuffing risk; force resets |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_SUPABASE_URL` | Public by design | Anyone | Not secrets. RLS + OAuth consent are the boundaries. Do not rely on hiding them. |

Storage rules:

- **Production secrets live in the hosting platform's secret manager**
  (e.g. the host's encrypted environment-variable store, or a dedicated
  manager such as Doppler / 1Password Secrets Automation / cloud KMS-backed
  store) — never in the repo, never in `.env` files on a laptop beyond local
  development, never in CI logs, chat, tickets, or screenshots. `.env.local`
  is git-ignored; `.env.example` contains placeholders only.
- Separate secrets per environment (local / staging / production): separate
  Supabase projects, separate Google OAuth clients, separate encryption keys.
  A local leak must not compromise production.
- Least privilege on the secret manager itself: only the deploy pipeline and
  the owner can read production values; audit who accessed what.
- Rotate on a schedule (see §3 for the encryption key; annually or on team
  change for the rest) and immediately on any suspected exposure — rotation
  is cheap, uncertainty is not.
- Before any commit, scan for accidental secrets (e.g. GitHub secret
  scanning / push protection if the repo is on GitHub, plus a local
  pre-commit check such as gitleaks). Enable these before the first push of
  this branch; the branch is local-only at the time of writing.

## 3. `TOKEN_ENCRYPTION_KEY` rotation

Implemented in this hardening pass in `lib/gmail/crypto.ts` (verified
against the code and covered by `tests/security.test.ts`): stored tokens
use a **versioned ciphertext format with a key id**, so old and new keys
can coexist during rotation:

```
v2:<keyId>:<iv>:<authTag>:<ciphertext>     (segments base64url-encoded)
```

Keyring env vars (server-only): `TOKEN_ENCRYPTION_KEY` +
`TOKEN_ENCRYPTION_KEY_ID` (current, default id `k1`),
`TOKEN_ENCRYPTION_KEY_PREVIOUS` + `TOKEN_ENCRYPTION_KEY_PREVIOUS_ID`
(decrypt-only during rotation), and optional `TOKEN_ENCRYPTION_KEYS_OLD`
(JSON map of older id → key). `reencryptToken()` / `needsReencryption()`
in `lib/gmail/crypto.ts` support batch or lazy re-encryption.

- `v2` — format version. Legacy unversioned ciphertexts (pre-hardening) are
  treated as `v1` and decrypted with the original single key.
- `<keyId>` — short identifier of the key that encrypted this value (not the
  key material). The server holds a keyring: one *current* key used for all
  new encryptions, plus any *previous* keys retained solely for decryption.
- Encryption is AES-256-GCM with a unique random nonce per token; the GCM
  tag makes tampering detectable. Keys are 32 random bytes, base64-encoded
  (`openssl rand -base64 32`).

Rotation procedure (routine or post-incident):

1. Generate the new key in the secret manager; assign it a new key id
   (e.g. `k2027-01`). Do not paste it into chat, tickets, or shell history
   on a shared machine.
2. Deploy configuration with the new key as *current* and the old key moved
   to the *previous/decrypt-only* set. From this moment, new encryptions
   (new connections, token refreshes) use the new key; existing ciphertexts
   still decrypt via their key id.
3. Re-encrypt existing rows: either lazily (on each user's next sync, decrypt
   with the old key and re-encrypt with the current key) or with a one-off
   server-side job that iterates `gmail_connections`, decrypts, re-encrypts,
   and updates. The job must log counts only — never token values, never
   ciphertexts. Lazy rotation leaves dormant accounts on the old key
   indefinitely; prefer the batch job, or lazy plus a deadline.
4. Verify: count rows by key id until zero rows reference the old key
   (query the prefix only, e.g. `split_part(encrypted_refresh_token,':',2)`,
   without selecting full ciphertexts into logs or tickets).
5. Remove the old key from the secret manager and redeploy. Only now is the
   old key actually retired — until step 5, a leak of the old key still
   matters for any row not yet re-encrypted.
6. Record the rotation (date, key ids, operator, verification query result)
   in the ops log. Never record key material.

**Key loss:** if the current key (and any previous keys still referenced by
stored rows) is lost, stored tokens are unrecoverable. Users must reconnect
Gmail; the tracker itself is unaffected. Back up keys in the secret manager
with the same care as the database — a DB backup without the key, or the key
without the DB, is useless for token recovery (and that separation is also a
security feature: store them under different access controls).

## 4. RLS isolation test

`scripts/rls-isolation-test.mjs` is a standalone harness that proves, against
a real Supabase project, that user B cannot read/update/delete user A's
rows and that neither user can read `gmail_connections`. It has **not** been
run against a real project yet (no credentials were available when it was
written) — running it green against a staging project with the production
schema applied is a launch blocker (see `SECURITY-CHECKLIST.md`).

Setup (test/staging project only — never production, never with real users):

1. Create a throwaway Supabase project. In the SQL Editor, run
   `supabase/schema.sql` in full.
2. In Authentication → Users, create two confirmed test users (A and B) with
   throwaway passwords used nowhere else. Note their user UUIDs.
3. Seed rows for user A so the cross-user checks are non-vacuous (without
   seeded `email_events` / `suggested_updates` / `application_activity` /
   `gmail_connections` rows, those checks pass trivially because there is
   nothing to leak; the script flags this). In the SQL Editor, replacing
   `<A_UUID>` with user A's UUID:

   ```sql
   do $$
   declare
     a uuid := '<A_UUID>';
     app_id uuid;
     ev_id uuid;
   begin
     insert into public.applications (user_id, title, organization, category)
     values (a, 'RLS seed application', 'Seed Org', 'Job')
     returning id into app_id;

     insert into public.email_events
       (user_id, gmail_message_id, sender, subject, snippet, received_at,
        application_id, decision, source)
     values (a, 'rls-seed-message-1', 'seed@example.com', 'Seed subject',
             'Seed snippet', now(), app_id, 'suggest', 'demo')
     returning id into ev_id;

     insert into public.suggested_updates
       (user_id, email_event_id, application_id, previous_status,
        proposed_status, confidence, reason)
     values (a, ev_id, app_id, 'Interested', 'Submitted', 0.950, 'Seed');

     insert into public.application_activity
       (user_id, application_id, email_event_id, source, event_type, summary)
     values (a, app_id, ev_id, 'demo', 'seed', 'Seed activity');

     insert into public.user_settings (user_id) values (a)
     on conflict (user_id) do nothing;

     -- Fake ciphertext only. Never put a real token in a test project.
     insert into public.gmail_connections
       (user_id, gmail_address, encrypted_access_token, encrypted_refresh_token)
     values (a, 'seed@example.com', 'test-not-a-real-token', 'test-not-a-real-token')
     on conflict (user_id) do nothing;
   end $$;
   ```

4. Run the harness with environment variables (shell history caution: prefer
   a local env file that is git-ignored, or your secret manager's CLI):

   ```bash
   SUPABASE_URL=https://YOUR_TEST_PROJECT.supabase.co \
   SUPABASE_ANON_KEY=YOUR_TEST_PROJECT_ANON_KEY \
   TEST_USER_A_EMAIL=a@example.com TEST_USER_A_PASSWORD='...' \
   TEST_USER_B_EMAIL=b@example.com TEST_USER_B_PASSWORD='...' \
   node scripts/rls-isolation-test.mjs
   ```

   It signs in as both users, creates an application as A, asserts B cannot
   select/update/delete it (and cannot insert rows owned by A), asserts B
   cannot read A's `email_events`, `suggested_updates`,
   `application_activity`, or `user_settings`, asserts neither A nor B (nor
   an unauthenticated client) can read `gmail_connections`, cleans up the
   application it created, prints PASS/FAIL per check, and exits non-zero on
   any failure. It never prints passwords or tokens.
5. Record the run (date, project, schema version/commit, result) in the ops
   log. Re-run after **every** schema/policy change and before launch.

## 5. Incident playbooks

General rules for all incidents: **contain first, investigate second, notify
on the legal clock.** Preserve evidence (logs, timestamps) before rotating
things away, but never let evidence-gathering delay revocation of live
credentials. Write down what happened, when, and what you did, as you go.
Do not speculate publicly; do not describe the product as unhackable.

**Notification duties (legal confirmation needed):** Oppfolio's owner is
UK-based, so UK GDPR / Data Protection Act 2018 is the working assumption:
notify the ICO within **72 hours** of becoming aware of a personal-data
breach likely to risk individuals' rights, and notify affected users without
undue delay if the risk is high. If Nigerian users are in scope, Nigeria's
Data Protection Act (NDPA 2023) and the NDPC may impose parallel duties
(breach notification to the Commission within 72 hours of awareness, and to
data subjects where high risk). **Which regimes apply, who the controller
is, and the exact thresholds/timelines must be confirmed with qualified
legal advice before launch** — this runbook is not legal advice. Google's
own requirements also apply to restricted-scope data: expect to notify
Google and cooperate with its review, and expect CASA/verification
consequences if the incident shows control failures.

### 5.1 A user's Google refresh token leaked

(e.g. found in a log, a support screenshot, a compromised device.)

1. **Contain/revoke:** disconnect that user server-side: call Google's token
   revocation endpoint for the grant and delete the stored tokens
   (`gmail_connections` row). If revocation via API is impossible, instruct
   the user to revoke Oppfolio in their Google Account third-party
   access settings immediately, and verify the grant is gone.
2. **Scope:** determine how the token leaked and whether other users are
   affected. If the cause is systemic (logging bug, DB exposure), escalate
   to 5.2/5.4 and consider revoking **all** grants.
3. **Rotate:** the user reconnects Gmail only after the cause is fixed; a
   fresh grant issues fresh tokens.
4. **Notify:** inform the affected user plainly: what leaked, that mailbox
   read access was possible, what was revoked and when, and what to check
   (Google Account security activity). Assess ICO/NDPC notification per the
   note above (legal confirmation needed).

### 5.2 Database leak (dump, backup, or read access by an attacker)

1. **Contain:** cut the access path (revoke the compromised credential,
   close the exposed endpoint/backup bucket, rotate DB passwords and API
   keys). Preserve logs for forensics.
2. **Assume tokens are exposed:** the dump contains encrypted tokens. If
   there is any chance the encryption key was also accessible, treat every
   connected mailbox as compromised: revoke all Google grants (per-user
   revocation calls; if that fails at scale, ask Google for guidance and
   instruct all users to revoke in Google Account settings), delete stored
   tokens, and require reconnection after remediation.
3. **Rotate:** service-role key, DB credentials, and — if key exposure is
   possible — the token-encryption key per §3 (noting re-encryption does
   not help against a dump already taken with the old key; revocation is
   what protects mailboxes).
4. **Notify:** affected users (application records + email metadata are
   personal data), ICO within 72 hours if the risk threshold is met, NDPC
   if NDPA applies (legal confirmation needed), and Google given
   restricted-scope data involvement.

### 5.3 Token-encryption key leaked

1. **Contain:** remove the key from wherever it leaked (repo history, log,
   chat) — but assume it is permanently known to whoever saw it. Deleting
   the message is not containment.
2. **Decide on revocation:** key alone (without DB) decrypts nothing. Key
   plus any plausible DB/ciphertext access = all mailboxes compromised →
   revoke all grants as in 5.2. If you cannot rule out ciphertext access,
   revoke. The cost of revoking is user inconvenience; the cost of not
   revoking is mailbox compromise.
3. **Rotate:** generate a new key, deploy as current with the leaked key as
   decrypt-only, batch re-encrypt all rows (§3), then remove the leaked key.
   Until re-encryption completes, new ciphertexts are safe but old ones are
   readable by anyone holding the leaked key and a DB copy.
4. **Notify:** as in 5.2, scaled to whether mailbox access was actually
   possible (legal confirmation needed).

### 5.4 Service-role key leaked

This is the most severe single-secret leak: it bypasses RLS and reads
everything, including encrypted tokens and all users' metadata.

1. **Contain immediately:** rotate/reset the service-role key in Supabase
   (Project Settings → API) and redeploy the server with the new key. The
   old key must stop working everywhere, including any other service that
   was (wrongly) using it.
2. **Assess use:** review Supabase/Postgres logs for reads/writes not
   attributable to the application (bulk selects on `gmail_connections`,
   `email_events`, unusual source IPs/times). Determine the exposure window.
3. **Tokens:** if `gmail_connections` was read, ciphertexts are out. Without
   the encryption key they are not directly usable, but rotate the
   encryption key (§3) anyway if there is any doubt, and revoke grants if
   key exposure is also plausible.
4. **Notify:** users + ICO/NDPC assessment (legal confirmation needed);
   Google if restricted-scope data was accessed.

### 5.5 Google client secret leaked

1. **Contain:** rotate the secret in Google Cloud Console (create new secret
   / new OAuth client if needed), update the secret manager, redeploy.
   Delete the old secret so it stops working.
2. **Assess:** the secret alone does not grant mailbox access — an attacker
   still needs a user's consent flow or existing tokens — but it enables
   convincing impersonation of the app in OAuth flows. Check Google Cloud
   audit logs / OAuth consent activity for anomalies, and confirm redirect
   URIs on the client were not altered (an added attacker redirect URI is a
   critical finding: remove it, treat resulting grants as compromised,
   revoke them).
3. **Notify:** proportionate to findings; if users were phished through a
   fake consent flow, notify them and assess regulator duties (legal
   confirmation needed).

### 5.6 Also prepare for

- **Supabase Auth abuse** (credential stuffing, signup spam): enable email
  confirmation, password policy, rate limits, CAPTCHA if abuse appears;
  force password resets for affected accounts.
- **Dependency compromise** (malicious npm package): pin via lockfile, CI
  audit (§7), Dependabot; if a compromised version shipped, treat as a
  server compromise and rotate all server secrets.

## 6. Monitoring and alerting (recommendations — not yet in place)

Nothing in this section exists yet; it is a launch requirement, not a
description. Minimum viable set before real users:

- **Error tracking** (e.g. Sentry) on server routes, with scrubbing so
  tokens, subjects, snippets, and secrets never reach the tracker.
- **Uptime/health check** on the production URL with an alert to a channel
  the owner actually reads.
- **Auth anomaly alerts:** spikes in failed logins, signups, password
  resets (Supabase Auth logs / host logs).
- **Gmail sync anomaly alerts:** unusual sync volume per user, repeated
  token-refresh failures, disconnect/revoke failures, any service-role
  query erroring on RLS-adjacent paths. A sudden bulk read of
  `gmail_connections` should page a human.
- **Audit logging:** append-only record of security-relevant events —
  Gmail connect/disconnect, token revocation, account deletion, settings
  changes (auto-apply on/off), admin/secret access — with user id and
  timestamp, **without** message content or tokens. Define retention
  (propose ≤12 months for audit, ≤30 days for operational logs) and enforce
  it. `application_activity` covers application-status history, not
  security audit; do not conflate them.
- **Log hygiene rule:** tokens, secrets, subjects, and snippets never appear
  in any log, analytics event, or error report. Test this by grepping logs
  after a sync in staging.
- Review Supabase and hosting dashboards weekly at minimum; alerting that
  nobody reads is not monitoring.

## 7. Backups, restore, and dependency updates

**Backups/restore:**

- Enable Supabase automated backups (plan-dependent; confirm retention and
  point-in-time recovery availability for the chosen tier) and record the
  backup region in `PRIVACY-DATA-MAP.md`.
- **Test a restore** into a throwaway project before launch and at least
  quarterly: schema, RLS policies, and data must come back, and the RLS
  isolation harness (§4) must pass against the restored project. An untested
  backup is a hope, not a backup.
- Backups contain encrypted tokens and email metadata: encrypt at rest,
  restrict access to the owner, and remember deleted data ages out only
  within the backup cycle — state that period in the privacy notice.
- Back up the token-encryption key separately from the database (§3).

**Dependency updates:**

- Dependabot (`.github/dependabot.yml`) opens weekly npm update PRs with
  minor/patch grouped; review and merge promptly, majors deliberately.
- CI (`.github/workflows/ci.yml`) runs typecheck, tests, build, and
  `npm audit --audit-level=high` on every push/PR. The audit step is
  currently non-blocking while the baseline is triaged (reasoning in the
  workflow file); flipping it to blocking is a launch blocker.
- Keep `package-lock.json` committed; CI uses `npm ci` so builds are
  reproducible. Investigate any new install scripts in dependencies before
  merging their updates.

## 8. Responsible disclosure

Placeholder — replace before public launch and publish the final version on
the production domain (e.g. `/.well-known/security.txt` plus a page linked
from the privacy notice):

> **Reporting a security issue:** email `security@<TODO-production-domain>`
> (monitored by the owner; TODO: confirm mailbox exists and is read).
> Please include steps to reproduce and the impact you observed. Do not
> access other users' data, do not test against production accounts that
> are not yours, and give us a reasonable window to fix before public
> disclosure. We will acknowledge reports within TODO business days.
> There is currently no bug-bounty programme; good-faith reports are
> welcome and will be credited if you wish.

Until that mailbox exists, this section is aspirational — do not publish the
placeholder address publicly.
