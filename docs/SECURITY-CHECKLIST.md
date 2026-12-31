# Oppfolio — security checklist (OWASP ASVS-mapped)

_Last updated: 31 December 2026. Status key: **done** = implemented and
evidenced; **partial** = implemented in code during the current hardening
pass or partly in place, but **not yet verified live** (treat as unproven);
**todo** = not done. "Launch blocker" means: do not put real users or real
mailboxes on the product until this is cleared. ASVS references are to
OWASP ASVS 4.0 chapters (V1 architecture, V2 authentication, V3 session,
V4 access control, V5 validation, V6 cryptography, V7 error handling/logging,
V8 data protection, V9 communications, V10 malicious code, V11 business
logic, V12 files, V13 API, V14 configuration). This checklist is honest
over flattering: an independent penetration test and Google's CASA
assessment will check these claims from the outside._

| Area (ASVS) | Control | Status | Evidence / file | Launch blocker |
|---|---|---|---|---|
| Architecture (V1) | Trust boundaries documented; browser holds no Google tokens or server secrets | partial — documented, verify live | `docs/SECURITY.md` §1 | N |
| Auth (V2) | Supabase email/password auth; passwords hashed by Supabase, never handled by app code | partial — implemented in code, verify live | Supabase Auth; `lib/supabase/` | N |
| Auth (V2) | Email confirmation enabled; strong password policy | todo — dashboard setting, not yet confirmed on a real project | README launch blockers | Y |
| Auth (V2) | Auth abuse protection: login/signup rate limits, CAPTCHA if abuse appears | todo | `docs/SECURITY.md` §5.6 | Y |
| Auth (V2) | Account recovery flow does not leak account existence; reset tokens single-use/expiring (Supabase-managed) | partial — verify live | Supabase Auth settings | N |
| Session (V3) | Session cookies httpOnly/secure/sameSite via Supabase SSR helpers | partial — implemented in code, verify live | `lib/supabase/server.ts` | N |
| Session (V3) | Logout invalidates session; session expiry/refresh sane | partial — verify live | Supabase Auth | N |
| Session (V3) | CSRF protection on state-changing API routes (sameSite cookies + origin checks where applicable) | partial — implemented in code, verify live | `app/api/` route handlers | Y |
| Access control / RLS (V4) | Own-row RLS policies on `applications`, `user_settings`, `email_events`, `suggested_updates`, `application_activity` | partial — schema written, not yet proven on a real project | `supabase/schema.sql` | Y |
| Access control / RLS (V4) | `gmail_connections` unreachable by anon/authenticated (privileges revoked, RLS on, no policies); service role only | partial — schema written, verify live | `supabase/schema.sql` | Y |
| Access control / RLS (V4) | Two-user RLS isolation test passes against a real (staging) project | todo — harness written, not yet run (no credentials available) | `scripts/rls-isolation-test.mjs`; `docs/SECURITY.md` §4 | Y |
| Access control / RLS (V4) | Every service-role query filters by session-authenticated `user_id`; `user_id` never taken from client input | partial — implemented in code, needs review + pen test | `lib/gmail/repository.ts`, `app/api/` | Y |
| Access control / RLS (V4) | IDOR checks on suggestion approve/reject, settings, disconnect, delete-data endpoints | partial — implemented in code, verify live | `app/api/gmail/` | Y |
| Validation (V5) | Server-side input validation + DB check constraints (lengths, enums, ranges) on all user/Gmail-derived fields | partial — constraints in schema; route validation verify live | `supabase/schema.sql`; `app/api/` | N |
| Validation (V5) | Output encoding: React escaping; no `dangerouslySetInnerHTML` with email-derived content (subjects/snippets are attacker-controlled) | partial — verify in code review | `app/` | Y |
| Validation (V5) | Gmail parser treats message content as untrusted; classification cannot trigger actions beyond ask-first suggestions | partial — tests exist, verify live | `lib/gmail/parser.ts`, `tests/` | N |
| Crypto / token storage (V6) | Google refresh/access tokens encrypted at rest, AES-256-GCM, unique nonce per token, server-only key | partial — implemented in code, verify live | `lib/gmail/crypto.ts`; `PRIVACY-DATA-MAP.md` | Y |
| Crypto / token storage (V6) | Versioned ciphertext (v2 + key id), decrypt-old/encrypt-new key rotation procedure | partial — implemented + unit-tested, rotation rehearsal still required | `lib/gmail/crypto.ts`, `docs/SECURITY.md` §3 | Y |
| Crypto / token storage (V6) | Tokens never in browser, mobile bundle, logs, analytics, or error reports | partial — by design; grep staging logs to prove | `docs/SECURITY.md` §1, §6 | Y |
| Crypto / token storage (V6) | Disconnect revokes grant with Google **and** deletes stored tokens | partial — implemented in code, verify live with a test mailbox | `app/api/gmail/disconnect/` | Y |
| Headers / CSP (V14) | Security headers: CSP, `X-Content-Type-Options`, `Referrer-Policy`, frame protection, HSTS (host-level) | partial — implemented in code in this pass, verify live with a header scan | `next.config.ts` / middleware | Y |
| Headers / CSP (V14) | No `NEXT_PUBLIC_` leakage of server secrets; build output scanned for secret names/values | partial — verify on production build | `.env.example` conventions | Y |
| Rate limiting (V11/V13) | Rate limits on API routes, especially Gmail sync/connect and auth-adjacent endpoints | partial — implemented in code in this pass, verify live (incl. multi-instance behaviour) | `app/api/` | Y |
| Rate limiting (V11/V13) | Sync idempotency (unique `user_id+gmail_message_id`, one suggestion per event) prevents duplicate processing | partial — schema + tests, verify live | `supabase/schema.sql`; `tests/sync.test.ts` | N |
| Business logic (V11) | Ask-first default: no status change without user approval; auto-apply explicit opt-in, off by default | partial — implemented in code + tests, verify live | `user_settings.auto_apply_enabled`; `lib/gmail/` | Y |
| Audit logging (V7) | Security audit log (connect/disconnect/revoke/delete/settings change), no message content or tokens | todo — `application_activity` is product history, not security audit | `docs/SECURITY.md` §6 | Y |
| Error handling (V7) | Errors do not leak stack traces, SQL, tokens, or other users' data to clients | partial — verify live | `app/api/` | N |
| Account deletion (V8) | Self-serve account deletion end-to-end: account, applications, Gmail metadata, suggestions, tokens revoked + deleted | todo — privacy page currently says not yet implemented | `app/privacy/page.tsx`; README blockers | Y |
| Account deletion (V8) | Public web deletion-request path (Play) + in-app initiation (Apple 5.1.1(v)); deletion verified live incl. backup ageing | todo | `docs/MOBILE-LAUNCH.md` | Y |
| Data protection (V8) | Metadata-only Gmail storage; bodies/attachments never persisted; retention enforced (per-user `retention_days`, expiry function) | partial — schema + function written; scheduled job + live verification todo | `supabase/schema.sql`; `PRIVACY-DATA-MAP.md` | Y |
| Data protection (V8) | Data export (JSON) incl. Gmail metadata/suggestions | partial — applications export exists; Gmail data export todo | README features | N |
| Privacy / Gmail Limited Use (V8) | `gmail.readonly` only; no ads/sale/human reading beyond permitted exceptions; Limited Use compliance in privacy notice | partial — draft notice + data map; legal review todo | `PRIVACY-DATA-MAP.md`; `app/privacy/page.tsx` | Y |
| Privacy / Gmail Limited Use (V8) | Granular consent: plain-language pre-consent explanation, separate auto-apply opt-in, easy withdrawal, consent records | partial — implemented in code, verify live; consent-record storage confirm | `app/api/gmail/connect/`; `PRIVACY-DATA-MAP.md` | Y |
| Communications (V9) | HTTPS everywhere in production; HSTS; secure cookie flags | todo — no production deployment yet | `docs/SECURITY.md` §6 | Y |
| Supply chain (V10/V14) | Lockfile committed; CI `npm ci`, typecheck, tests, build on push/PR | partial — CI added in this pass, not yet run on a remote (branch local-only) | `.github/workflows/ci.yml` | N |
| Supply chain (V10/V14) | `npm audit --audit-level=high` in CI | partial — non-blocking until baseline triaged; flip to blocking before launch | `.github/workflows/ci.yml` (reasoning in file) | Y |
| Supply chain (V10/V14) | Dependabot weekly npm updates, minor/patch grouped; GitHub Actions updates | partial — config added in this pass, activates on push | `.github/dependabot.yml` | N |
| Supply chain (V10/V14) | Secret scanning / push protection on the repo; actions pinned (SHA pinning considered) | todo — enable before first push | `docs/SECURITY.md` §2 | Y |
| Infra (V14) | Secrets in hosting secret manager, per-environment separation, least-privilege access | todo — no production deployment yet | `docs/SECURITY.md` §2 | Y |
| Infra (V14) | Monitoring/alerting: error tracking (scrubbed), uptime, auth + sync anomaly alerts | todo | `docs/SECURITY.md` §6 | Y |
| Infra (V14) | Backups enabled **and restore tested** (incl. RLS harness passing on restored project) | todo | `docs/SECURITY.md` §7 | Y |
| Infra (V14) | Incident playbooks (token/DB/key/service-role/client-secret leaks) incl. regulator notification assessment | partial — written; legal confirmation of ICO/NDPA duties todo | `docs/SECURITY.md` §5 | Y |
| Infra (V14) | Responsible disclosure contact published (`security.txt`) | todo — placeholder only | `docs/SECURITY.md` §8 | N |

## Launch blockers (consolidated)

Nothing here is optional for a public launch with real users or real
mailboxes. The tracker can launch without Gmail; Gmail cannot open to the
public until item 1 clears.

1. **Google restricted-scope verification + annual CASA security
   assessment** for `gmail.readonly` (weeks of lead time, assessor fees).
   Until then: ≤100 allowlisted test users, unverified-app warnings, 7-day
   refresh-token expiry in Testing status. See `MOBILE-LAUNCH.md`.
2. **Independent penetration test** of the production-like deployment,
   covering auth, RLS/IDOR, service-role routes, OAuth flow, headers/CSP,
   and rate limiting — with findings remediated and retested. (CASA may
   overlap but does not replace thinking about your own threat model.)
3. **Real Supabase RLS isolation test**: apply `supabase/schema.sql` to a
   staging project, seed user A per `docs/SECURITY.md` §4, and run
   `scripts/rls-isolation-test.mjs` green. Re-run after every policy change.
4. **Monitoring and alerting live** (error tracking with scrubbing, uptime,
   auth/sync anomalies, security audit log) with alerts reaching a human.
5. **Backups tested**: restore into a throwaway project, verify schema/RLS/
   data, RLS harness green on the restore. Record backup region/retention.
6. **Account deletion verified live** end-to-end (in-app + web request path,
   Gmail revocation, cascade behaviour, backup ageing), plus disconnect/
   revocation verified with a real test mailbox.
7. **Privacy/legal review**: controller identity, DPIA for Gmail sync, final
   privacy notice matching `PRIVACY-DATA-MAP.md`, DPAs/regions/transfers,
   retention enforcement, ICO/NDPA breach-notification duties confirmed by
   a qualified adviser.
8. **Store data-safety forms** (Play Data safety, Apple privacy labels)
   consistent with the privacy notice and OAuth consent text; demo/reviewer
   account working; account-deletion paths reachable by reviewers.
9. **Production hardening verified live**: email confirmation + auth abuse
   protections, security headers/CSP scanned, rate limiting under load,
   `npm audit` blocking in CI with a clean/triaged baseline, secret
   scanning on, secrets in a secret manager with per-environment separation.
10. **Token-encryption rotation proven**: v2 keyring format confirmed against
    code, rotation rehearsed on staging (old rows re-encrypted, old key
    removed), key backup procedure tested.
