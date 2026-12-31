# Oppfolio — privacy data map

_Last updated: 31 December 2026. This is an internal engineering/privacy map, not
the public privacy notice and not legal advice. The public notice must be completed
with the real data controller, contact details and hosting regions, and reviewed
by a qualified adviser before public launch._

## Scope of this update

The MVP originally collected no Gmail data. Oppfolio now includes an
**optional, opt-in, read-only Gmail sync** (`gmail.readonly` restricted scope)
that looks for application-related messages (e.g. confirmations, interview
invites, decisions) and proposes status updates. Default behaviour is
**ask-first**: a suggested update is never applied until the user approves it,
unless the user explicitly turns on auto-update. This map records what that
feature touches so the privacy notice, Play Data safety form, Apple privacy
labels and Google OAuth verification all tell the same story.

## Data inventory

| Data | Source | Purpose | Stored where | User control |
|---|---|---|---|---|
| Account email + password hash | User / Supabase Auth | Authentication | Supabase (Auth) | Account settings; deletion workflow (launch blocker until complete) |
| Opportunity title, organisation, category, status, deadline, next action, notes | User entry | Core tracking | Supabase Postgres, RLS-scoped to owner | View, edit, delete, JSON export |
| Gmail account identifier (connected Google account email) | Google OAuth | Show which mailbox is connected; match sync to account | Supabase Postgres | Disconnect at any time |
| Google OAuth access token | Google OAuth | Call Gmail API during sync | Server-side only; short-lived; never sent to browser/app | Revoked on disconnect |
| Google OAuth refresh token | Google OAuth | Renew access without re-consent | Supabase Postgres, **encrypted at rest** (see below); server-side only | Deleted + revoked on disconnect/account deletion |
| Gmail message metadata for matched messages: message/thread ID, sender, subject, date, snippet | Gmail API (`gmail.readonly`) | Detect application events; show the user why an update is suggested | Supabase Postgres, RLS-scoped to owner | View via suggested updates; deleted on disconnect (see retention) |
| Suggested updates (proposed status change, matched application, confidence/reason, state: pending/accepted/rejected) | Derived from metadata | Ask-first approval flow | Supabase Postgres | Accept/reject; deleted with account |
| Discovered application suggestions (company, role, category, inferred status, confidence, source sender/subject/snippet, first/last seen, email count, state: pending/accepted/dismissed) | Derived from metadata of unmatched recruiting email in the user's lookback window (15/30/90 days, default 15) | Let users add applications they already made without manual entry; dismissed rows are kept only to avoid re-suggesting | Supabase Postgres, RLS-scoped to owner | Add/dismiss in Gmail sync; deleted on Gmail-data deletion and with account. Nothing is tracked until the user approves |
| Sync state (last sync time, history/page cursor, error state) | System | Incremental sync, avoid reprocessing | Supabase Postgres | Reset on disconnect |
| Auto-update preference (default: off / ask-first) | User setting | Whether approved-type updates apply automatically | Supabase Postgres | Change any time |
| Operational logs (timestamps, error codes, request IDs) | System | Debugging, abuse prevention | Hosting/Supabase logs | Must not contain message bodies, subjects, tokens or secrets |

### Deliberately not stored

- **Full email bodies and attachments are not persisted.** Sync reads message
  content transiently on the server only as far as needed to classify a matched
  message; what is kept is the metadata row above. If a future change needs body
  text stored, update this map, the privacy notice and store forms first.
- No Gmail data is used for advertising, sold, or shared with data brokers, and
  no human reads users' email except where the user explicitly asks for support
  involving it, for security investigation, or as required by law — consistent
  with the Google API Services User Data Policy / Limited Use requirements.
- Not collected: CVs, identity documents, contacts, location, payment
  information (until/unless a future feature adds them with its own review).

## Token and secret handling

- Refresh tokens are encrypted at rest with an application-level key
  (`TOKEN_ENCRYPTION_KEY`, server environment only — never `NEXT_PUBLIC_`, never
  in the repo, never in client bundles). Use authenticated encryption
  (e.g. AES-256-GCM) with a unique nonce per token; plan key rotation (re-encrypt
  on next sync; old key retained only until rotation completes).
- `GOOGLE_CLIENT_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` are server-only secrets
  with the same handling. The service-role key bypasses RLS: any route using it
  must authenticate the user and scope every query to that user explicitly.
- Access tokens are kept only in server memory / short-lived storage and never
  returned to the browser or mobile app.
- Tokens, message subjects/snippets and secrets must never appear in logs,
  analytics, error reports or support tooling.
- Disconnect = revoke the grant with Google **and** delete stored tokens; do not
  rely on deletion alone. Users can also revoke access themselves in their
  Google Account third-party access settings — say so in the UI and notice.

## Lawful basis and consent (UK GDPR framing — confirm with adviser)

Enoch is UK-based, so the working assumption is UK GDPR / Data Protection Act
2018; confirm controller identity, establishment and target markets before launch
(other regimes may add requirements).

- **Core tracker** (account + application records): contract (providing the
  service the user signed up for), with legitimate interests for security/abuse
  prevention.
- **Gmail sync**: **consent** — explicit, opt-in, granular (separate from account
  creation), informed (plain-language explanation before the Google consent
  screen: what is read, what is stored — metadata only — and that updates are
  ask-first by default), and withdrawable as easily as it was given
  (disconnect in settings + Google-side revocation). The Google OAuth consent
  screen is not a substitute for Oppfolio's own explanation.
- **Auto-update**: separate explicit opt-in on top of Gmail consent; default off.
- **Auto-discovery** is part of Gmail sync consent: unmatched recruiting
  metadata may be turned into a suggestion, but an application is only
  created when the user explicitly approves it. Lookback window is
  user-selectable (15 days default).
- No pre-ticked boxes, no bundling Gmail consent into terms acceptance, no
  dark patterns. Record consent timestamp/version for accountability.
- Special-category data: application emails could incidentally reveal e.g.
  health or other sensitive information in subject lines/snippets. Minimise
  (metadata-only, short retention), never profile on it, and flag this in the
  DPIA (below).

## Retention and deletion

| Data | Retention rule (to confirm and then enforce in code) |
|---|---|
| Application records | Until user deletes them or deletes account |
| Gmail metadata + suggested updates | Only while Gmail is connected and the suggestion is relevant; delete on disconnect, and prune accepted/rejected suggestions after a defined period (propose 90 days — confirm) |
| OAuth tokens | Deleted immediately on disconnect or account deletion; grant revoked with Google |
| Account data on deletion | Delete account, applications, Gmail metadata, suggestions, tokens; complete within a stated period (propose 30 days max, usually immediate) and tell the user |
| Backups | Deleted data ages out of backups within the backup cycle (state the period, e.g. ≤30 days); backups are encrypted and access-controlled |
| Logs | Short, defined period (propose ≤30 days); no message content/tokens ever |

Deletion must cover both store requirements: in-app initiation (Apple 5.1.1(v))
and a public web deletion-request path (Google Play Data safety), plus the
in-product disconnect for Gmail alone. Test deletion end-to-end, including
cascade behaviour and token revocation, before launch.

## Subprocessors and transfers

| Provider | Role | Data involved | Notes to complete |
|---|---|---|---|
| Supabase | Database, auth, hosting of data | All account/application/Gmail-metadata rows, encrypted tokens | Project region; DPA; subprocessor list; backup region/retention |
| Google (Gmail API / OAuth) | Source of email data; identity for the connected mailbox | OAuth tokens, message metadata/content in transit | Google API Services User Data Policy + Limited Use; restricted-scope verification + annual CASA assessment (see `docs/MOBILE-LAUNCH.md`) |
| Hosting provider (Next.js server) | Runs server routes incl. Gmail sync | Transient message content during classification; logs | Name provider/region; DPA |
| Email provider for account mail (if separate) | Confirmation/reset emails | Account email | Name provider/region |

International transfers: record where each provider processes data and the
transfer safeguard relied on (UK adequacy / IDTA / UK addendum to SCCs as
applicable). Do not launch publicly with this section blank.

## User rights

Provide working processes (not just policy text) for: access/export (JSON export
exists for applications — extend to Gmail metadata/suggestions), rectification,
erasure, restriction, objection, portability, and withdrawal of Gmail consent.
State response times (UK GDPR: one month, extendable in defined cases), identity
verification proportionate to the request, and the right to complain to the ICO.
Rights requests must also trigger token revocation where erasure/disconnect is
involved.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Refresh-token theft (DB leak, service-role key leak, log leak) | Attacker reads user's whole mailbox — the worst-case incident for this product | Encryption at rest with server-only key, RLS + explicit user scoping on service-role routes, no tokens in logs/clients, secret rotation plan, least-privilege Google scope (`gmail.readonly`, nothing broader), monitoring for anomalous sync |
| Over-collection / scope creep | Verification failure, user-trust loss, regulatory exposure | Metadata-only storage, classification on server transiently, no body/attachment persistence, query filters limited to application-related mail where feasible |
| False suggested updates / wrong auto-update | User misses a real deadline or believes a wrong status | Ask-first default, show source message metadata with each suggestion, easy undo, auto-update opt-in only |
| Google verification / CASA failure or delay | Gmail feature cannot open to the public (100 test-user cap) | Launch tracker without depending on Gmail; start verification early; annual reassessment budgeted |
| Consent defects (bundled, uninformed, hard to withdraw) | Unlawful processing | Granular opt-in, plain-language pre-consent explanation, one-click disconnect + revocation, consent records |
| Sensitive content in subjects/snippets | Incidental special-category data at rest | Minimisation, short retention, no profiling, access controls, DPIA |
| Subprocessor/region surprises | Transfer non-compliance | Complete the table above before launch; DPAs in place |
| Account-deletion gaps (backups, tokens, suggestions left behind) | Store rejection; rights failure | End-to-end deletion test incl. revocation and backup ageing; stated completion period |

## Before public launch — checklist

- [ ] Data controller identity, contact, and (if required) ICO registration/DPO decision
- [ ] DPIA for Gmail sync (large-scale/systematic monitoring of email content is
      exactly the kind of processing that warrants one)
- [ ] Public privacy notice matching this map + store forms + OAuth consent text
- [ ] Retention periods above confirmed and enforced by scheduled deletion jobs
- [ ] Account deletion + Gmail disconnect/revocation tested end-to-end
- [ ] Subprocessor DPAs, regions and transfer safeguards documented
- [ ] Google restricted-scope verification + CASA completed (or Gmail stays
      test-user-only and is not marketed)
- [ ] Incident-response plan covering token compromise (revoke all grants,
      rotate keys/secrets, notify users/ICO within statutory timelines)
- [ ] Age-appropriate safeguards / minimum-age decision for student users
- [ ] Qualified legal/privacy review sign-off
