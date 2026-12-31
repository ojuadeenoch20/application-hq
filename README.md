# Oppfolio

*Every opportunity. One portfolio.* (Formerly Application HQ; repository and
folder names are unchanged for now.)

A multi-user tracker for jobs, internships and scholarship applications, built
with Next.js 15 and Supabase, with optional read-only Gmail sync that finds
applications you have already made and proposes status updates from
application-related email — no manual adding required.

> **Status: development build, not production-ready.** It has not been
> independently security-audited. Do not put real users or real mailboxes on it
> until the launch blockers below are cleared. Never describe it as unhackable.

## Features

- Responsive Next.js interface (App Router, TypeScript)
- Supabase email/password authentication
- Application create / list / status update / delete, with category, deadline
  and next action
- Dashboard counts and deadline summary
- JSON export of your application data
- PostgreSQL Row Level Security (RLS) so each user can only access their own rows
- Draft privacy notice (`/privacy`) and internal data map (`PRIVACY-DATA-MAP.md`)
- **Demo mode** — explore the product with seeded sample applications, without
  creating an account or connecting a real mailbox. Also used to give app-store
  reviewers a fully-featured path through the app.
- **Gmail sync (optional, opt-in, read-only)** — see below
- Mobile launch plan: [`docs/MOBILE-LAUNCH.md`](docs/MOBILE-LAUNCH.md)
  (Expo/React Native recommended over a Capacitor wrapper)

## How Gmail sync works

1. The user explicitly opts in and authorises Google OAuth with the single
   restricted scope `https://www.googleapis.com/auth/gmail.readonly`. Nothing
   broader is requested; Oppfolio cannot send, modify or delete mail.
2. OAuth happens server-side. Google access/refresh tokens never reach the
   browser; the refresh token is stored encrypted at rest
   (`TOKEN_ENCRYPTION_KEY`). Disconnecting revokes the grant with Google and
   deletes the stored tokens.
3. On sync, the server searches the mailbox for application-related messages
   (confirmations, interview invites, offers, rejections) from the user's
   chosen lookback window — **past 15 days by default, or 30/90 days** — and
   matches them to tracked applications. **Only message metadata is stored**
   (message/thread ID, sender, subject, date, snippet) — full bodies and
   attachments are not persisted. See `PRIVACY-DATA-MAP.md`.
4. **Auto-discovery:** recruiting email that does not match a tracked
   application becomes a **"Found in your inbox"** suggestion (company, role,
   inferred status, source email). Multiple emails about the same
   company + role collapse into one suggestion with the most advanced
   status. The user taps **Add to Oppfolio** to track it, or dismisses it —
   dismissed applications are never suggested again. Users do not have to
   add applications manually.
5. Each match to a tracked application becomes a **suggested update** in an
   inbox, showing the source message metadata so the user can see why it
   was suggested.
6. **Default is ask-first:** nothing is added and no status ever changes until
   the user accepts the suggestion. Users may explicitly opt in to
   auto-update for high-confidence status matches; it is off by default and
   can be turned off again at any time. Auto-update never creates new
   applications — discovery always asks first.

Existing deployments: run
`supabase/migrations/002-suggested-applications.sql` in the Supabase SQL
Editor (idempotent) before deploying this feature.

### Gmail and Google verification — read before promising this feature

`gmail.readonly` is a Google **restricted scope**. Until the app completes
Google OAuth verification **and** an annual third-party security assessment
(CASA), Gmail connect only works for up to 100 explicitly allowlisted test
users, who see an unverified-app warning and whose refresh tokens expire after
7 days in Testing status. In other words: the tracker can launch publicly
without Gmail, but Gmail sync cannot be offered to the general public until
Google approves it. Details and sources in `docs/MOBILE-LAUNCH.md`.

## Run locally

Requirements: Node.js 20.9+ (check the Next.js version's requirement), npm, and
a Supabase project. Gmail sync additionally needs a Google Cloud project with
the Gmail API enabled and an OAuth 2.0 web client.

1. `npm install`
2. In a new Supabase project (suggested name: `oppfolio`), open the SQL Editor and run `supabase/schema.sql`.
3. Copy `.env.example` to `.env.local` and fill it in (see below).
4. In Supabase Auth settings, set the site URL for local development:
   `http://localhost:3000`.
5. For Gmail: in Google Cloud Console, enable the Gmail API, configure the
   OAuth consent screen (app name: **Oppfolio** — the name users see on
   Google's consent screen is set in Google Cloud, not in this codebase;
   external; add your own address as a test user), create
   a web OAuth client, and add the redirect URI exactly as set in
   `GOOGLE_REDIRECT_URI` (locally e.g.
   `http://localhost:3000/api/gmail/callback` — must match the route the code
   actually exposes and the value registered with Google, character for
   character).
6. `npm run dev`, then open `http://localhost:3000`.

## Environment variables

Copy `.env.example` to `.env.local`. Placeholders only in the example file —
never commit real secrets; `.env.local` is git-ignored.

| Variable | Where | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Browser + server | Supabase project URL. Public by design. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser + server | Publishable/anon key. Not a secret; RLS is the access boundary. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server only** | Bypasses RLS. Never prefix with `NEXT_PUBLIC_`, never import into client code, never ship to mobile apps. Only server routes that authenticate the user and scope queries to that user may use it. |
| `GOOGLE_CLIENT_ID` | Server | OAuth web client ID from Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | **Server only** | OAuth client secret. Treat like a password; rotate if exposed. |
| `GOOGLE_REDIRECT_URI` | Server | Must exactly match a redirect URI registered on the OAuth client, per environment. |
| `TOKEN_ENCRYPTION_KEY` | **Server only** | Encrypts stored Google refresh tokens at rest. Generate a strong random key in the format the code expects (e.g. 32 random bytes, base64: `openssl rand -base64 32`). Losing it means stored tokens are unrecoverable (users must reconnect); leaking it plus the database compromises connected mailboxes. Plan rotation. |

## Commands

```bash
npm install        # install dependencies
npm run dev        # local development server
npm run build      # production build (also type-checks via Next.js)
npm run start      # serve the production build
npm run typecheck  # standalone type check
npm test           # vitest: Gmail parser/matcher/sync/crypto/OAuth tests
```

Automated tests cover the Gmail parser, matching/confidence and auto-apply
policy, idempotent sync, token encryption and OAuth helpers. Still required
before launch: manual/live verification — create two test users and confirm
user A cannot read, change or delete user B's applications, suggestions or
Gmail connection (RLS isolation); apply `supabase/schema.sql` to a real
project; connect a test mailbox and confirm suggested updates are ask-first
and disconnect revokes access.

## Security

This branch (`redesign/ui-v2-gmail`) is **local-only** — not pushed, not
deployed, not production-ready. Security documentation:

- [`docs/SECURITY.md`](docs/SECURITY.md) — runbook: architecture/trust
  boundaries, secret inventory, token-encryption key rotation, RLS
  isolation test setup, incident playbooks, monitoring, backups, disclosure
- [`docs/SECURITY-CHECKLIST.md`](docs/SECURITY-CHECKLIST.md) — OWASP
  ASVS-mapped checklist with honest done/partial/todo status and the
  consolidated launch blockers
- `scripts/rls-isolation-test.mjs` — standalone two-user RLS isolation
  harness (setup in `docs/SECURITY.md` §4; not yet run against a real
  project)

## Security warnings

- Development starter, not production-ready or independently audited.
- The publishable/anon key may be used in the browser; it is not a secret.
  RLS is the data-access boundary — test it with two users before trusting it.
- **Never** expose `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_SECRET` or
  `TOKEN_ENCRYPTION_KEY` in frontend code, `NEXT_PUBLIC_` variables, mobile app
  bundles, logs or the repo.
- Do not connect a real, sensitive mailbox until token encryption, disconnect/
  revocation and deletion have been tested end-to-end. A leaked refresh token
  means read access to that user's entire mailbox.
- Enable email confirmation and appropriate auth protections (rate limits,
  strong password policy, CAPTCHA if abuse appears) before launch.
- The privacy notice is a draft, not legal advice. Complete it with the real
  data controller, lawful bases, processors, hosting regions, transfers,
  retention, rights process and contact details; get qualified review.
  `PRIVACY-DATA-MAP.md` is the internal map it must match.
- Use OWASP ASVS as a security verification baseline.

## Launch blockers (honest list)

Nothing here is optional for a public launch with real users:

1. **Google restricted-scope verification + CASA security assessment** before
   Gmail sync can be offered beyond 100 allowlisted test users (weeks of lead
   time; assessor fees; annual renewal). See `docs/MOBILE-LAUNCH.md`.
2. Account deletion end-to-end (in-app initiation + public web request path),
   including Gmail token revocation and backup ageing — required by both app
   stores and by data-protection law.
3. Automated tests: RLS isolation, auth flows, Gmail classification/suggestion
   logic, deletion/disconnect. Plus CI running build + type check + tests.
4. Privacy/legal completion: controller identity, DPIA for Gmail sync, final
   privacy notice, DPAs/regions/transfers, retention enforcement jobs.
5. Production hardening: rate limiting, CSP/security headers review, monitoring
   and alerting, backup/restore test, incident-response plan (including
   token-compromise playbook), dependency updates.
6. Email confirmation and auth abuse protections enabled and tested.
7. Demo mode / reviewer account kept working and seeded realistically for
   store review; store privacy forms (Play Data safety, Apple labels) matching
   the privacy notice and OAuth consent text.
8. Mobile apps themselves: Expo/React Native build per `docs/MOBILE-LAUNCH.md`,
   including Play closed testing (12 testers / 14 days for new personal
   accounts) and store fees (Play US$25 one-time; Apple US$99/year — confirm
   at enrolment).

## Project docs

- `PRIVACY-DATA-MAP.md` — what data is collected, why, retention, subprocessors, risks
- `docs/MOBILE-LAUNCH.md` — Expo vs Capacitor, phased store launch, Gmail verification impact
- `supabase/schema.sql` — database schema and RLS policies

## Brand note

Oppfolio name/logo are original to this project. A formal trademark and
domain availability check is still required before public launch.
