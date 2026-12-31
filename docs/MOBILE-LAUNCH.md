# Oppfolio — mobile launch plan

_Status: planning document, written 31 December 2026. Fees and store/Google
requirements below were checked against official sources on that date; re-confirm
every fee, deadline, SDK/target-API requirement and form question at enrolment and
again at submission, because all of them change._

## Recommendation in one paragraph

**Ship the web app first, then build a real Expo / React Native app that talks to
the same Supabase backend — do not ship a thin Capacitor wrapper of the Next.js
site as the public store app.** Capacitor is the faster route to a binary, but
Oppfolio's Next.js app is server-rendered and uses server-side routes for
Gmail OAuth/token handling, so it cannot simply be bundled as static web assets
without either (a) pointing a WebView at the hosted site — the exact "website in
an app" pattern Apple rejects under Guideline 4.2 — or (b) a significant
static-export refactor that still leaves a WebView UX. Expo/React Native costs a
UI rewrite of the screens, but reuses the Supabase schema, RLS policies, auth and
the server-side Gmail sync unchanged, gives native navigation, push notifications
for deadlines (the feature that makes a mobile app worth installing), secure
on-device token storage, and a much lower review-rejection risk. Use Capacitor
only, if at all, as a private/internal test shell — not the store submission.

## Expo / React Native vs Capacitor

| Dimension | Expo / React Native | Capacitor |
|---|---|---|
| What it is | Native iOS/Android app written in React/TypeScript; Expo tooling (EAS Build/Submit/Update) compiles and uploads store binaries | Native shell with a WebView running your web bundle; plugins bridge to native APIs. Designed to drop into an existing web project, but requires a directory of built web assets with an `index.html` at its root |
| Fit with this codebase | Screens must be rewritten (no DOM/CSS), but data layer, Supabase queries, auth logic and all server code (Gmail OAuth, sync, token encryption) are reused as-is | Poor fit today: Next.js server components/route handlers cannot be bundled as static assets. Options are a hosted-URL WebView (wrapper risk, offline = broken) or a static-export rewrite that loses server features in the client |
| UX quality | Native navigation, gestures, lists, keyboard handling; feels like an app | WebView UX; scroll/keyboard/safe-area quirks; can be made decent but rarely feels native |
| Push notifications (deadline reminders) | First-class via Expo Notifications / APNs / FCM | Possible via plugins, more manual native configuration |
| Secure storage / biometrics | SecureStore (Keychain/Keystore), local auth | Plugins exist; WebView storage is weaker by default |
| Offline | Local cache (e.g. SQLite/MMKV) is straightforward | Depends on web caching; hosted-URL variant has none |
| Build tooling | EAS Build compiles iOS in the cloud — no Mac required to produce an App Store binary. Free plan exists; paid plans/usage fees apply beyond it (confirm current pricing) | iOS builds require macOS + Xcode locally (or a third-party Mac CI); Android needs Android Studio/SDK |
| Update speed | OTA JS updates via EAS Update for non-native changes (must not change the app's purpose or bypass review) | Web-bundle updates are easy if hosted, but that is precisely what review dislikes; bundled assets need a store release |
| Review risk | Low, provided the app is complete and useful | **High on iOS**: Guideline 4.2 (minimum functionality) — "websites served in an iOS app … do not make a quality app." Play is more tolerant but still enforces functionality/quality policies |
| Team skills | React/TypeScript transfers directly; some native-module learning curve | Web skills transfer fully; native project files still need occasional Swift/Kotlin/Gradle attention |
| Long-term cost | Second UI codebase to maintain alongside web | One UI codebase, but constrained by WebView and static-export limits |

Sources: Expo build docs <https://docs.expo.dev/build/setup/>; Capacitor
installing docs <https://capacitorjs.com/docs/v4/getting-started> (note: check the
current Capacitor major version's docs before any use); Apple App Review
<https://developer.apple.com/app-store/review/>.

### When Capacitor would be the right call

If the goal were only an internal/beta binary in days, or if the web app were a
static SPA with no server features, Capacitor would win on speed. Neither is true
for a public Oppfolio launch with Gmail sync. A middle path — Expo app for
the core tracker + deadline notifications, deep-linking to the web app for rare
admin tasks — keeps scope small.

## The Gmail constraint that shapes everything

`https://www.googleapis.com/auth/gmail.readonly` is a **restricted scope**. This
is the single biggest launch risk, bigger than either app store:

- Restricted scopes require Google's OAuth app verification before you can
  request them from general Google Accounts, and because Oppfolio stores /
  transmits restricted-scope data on a server (Supabase + server routes), it must
  also pass an **annual security assessment by a Google-approved third party**
  (the CASA — Cloud Application Security Assessment — framework). Expect this to
  take weeks and to cost money (assessor fees; get quotes — do not budget a
  specific figure from blogs). Source:
  <https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification>
  and <https://developers.google.com/workspace/gmail/api/auth/scopes>.
- Verification also requires, in practice: a verified domain you own, a public
  homepage, privacy policy and terms on that domain, accurate OAuth consent-screen
  branding, a justification for the scope, and a demo video showing the OAuth
  flow and how the data is used. The privacy policy must accurately describe the
  Gmail data use and comply with the Google API Services User Data Policy,
  including its Limited Use requirements (no selling data, no advertising use,
  no human reading except as permitted, etc. — read the current policy text
  before drafting).
- **Before verification, you are in test-user mode:** with the OAuth consent
  screen in "Testing" publishing status and external user type, only email
  addresses explicitly added to the test-user allowlist can authorise, capped at
  **100 test users**, and users see a testing/unverified warning. Refresh tokens
  for external apps in Testing status also expire after 7 days, so testers will
  need to reconnect Gmail weekly. Publishing unverified is strongly discouraged:
  danger warnings plus the same 100-user hard cap. Source:
  <https://developers.google.com/identity/protocols/oauth2/production-readiness/overview>.
- Practical consequence: **Gmail sync cannot be a public launch feature until
  verification + CASA are done.** The tracker itself (manual entry, deadlines,
  reminders) can launch without it. Plan the store launch so the app is fully
  useful with Gmail disconnected, and treat "Connect Gmail" as a feature that
  lights up for the public only after Google approval. Never market Gmail sync
  in store listings/screenshots before it is actually available to a new user —
  that is a misleading-metadata rejection risk on both stores.
- Consider whether a narrower scope could ever suffice. If a future version only
  needs headers/metadata, evaluate `gmail.metadata` — but confirm its current
  sensitivity classification in Google's docs first; do not assume it avoids
  verification. As long as message content/snippets are read to detect status
  changes, `gmail.readonly` is the honest scope. Request nothing broader (never
  `gmail.modify` or full `https://mail.google.com/`).

### Store review × Google verification interplay

- The two processes are independent: Play/App Store approval does **not** lift
  the 100-user OAuth cap, and Google OAuth verification does **not** guarantee
  store approval. An app can be live in both stores while Gmail connect still
  only works for allowlisted testers.
- Store reviewers must be able to review the whole app. Provide a demo account /
  fully-featured demo mode with seeded applications, and — if Gmail connect is
  visible in the build — add the reviewer's test account path: either pre-connect
  the demo account to a seeded test mailbox, or explain in review notes that
  Gmail is in Google verification and the demo account shows the resulting
  suggested-updates UI with sample data. A connect button that dead-ends in an
  "unverified app" warning during review invites rejection for broken
  functionality.
- Keep the three privacy disclosures consistent with each other: Google OAuth
  consent/privacy policy, Play Data safety form, and Apple privacy labels. A
  mismatch (e.g. Data safety says "no email collected" while the consent screen
  asks for Gmail) is itself an enforcement trigger.
- Sequence matters: start Google verification early (it is the long pole), but
  do not block the store launch of the non-Gmail tracker on it.

## Phased plan

### Phase 0 — Web hardening (prerequisite, mostly launch blockers in README)

- Production domain + HTTPS, privacy policy/terms/support pages on that domain.
- Account deletion (in-app initiation + web request path), data export, RLS
  isolation tests, rate limiting, monitoring, backups/restore test.
- Decide data controller identity, hosting regions, retention (see
  `PRIVACY-DATA-MAP.md`).

### Phase 1 — Accounts and paperwork (start early; identity checks take time)

- **Google Play Console:** one-time **US$25** registration fee. Identity
  verification required; organisation accounts need a D-U-N-S number. Confirm
  current fee/requirements at enrolment:
  <https://support.google.com/googleplay/android-developer/answer/14659200>.
- **Apple Developer Program:** **US$99 per membership year** (local-currency
  pricing may vary; fee waivers exist for some nonprofits/educational
  institutions/government). Organisation enrolment needs a D-U-N-S number and
  legal-entity verification. Confirm at enrolment:
  <https://developer.apple.com/programs/enroll/> and
  <https://developer.apple.com/help/account/membership/program-enrollment/>.
- Decide personal vs organisation accounts deliberately: the developer name shown
  in stores, tax/payment identity, and (Play) the closed-testing requirement
  below all depend on it. Changing later is painful.
- Reserve the app name / bundle ID / package name; check trademark conflicts.

### Phase 2 — Expo app MVP (tracker-first, Gmail-optional)

- Screens: sign-in, dashboard, application list/detail, add/edit, deadlines,
  suggested-updates inbox (works with demo/sample data), settings incl. account
  deletion and Gmail connect/disconnect.
- Native value-adds that justify existence next to the website: push deadline
  reminders, offline viewing of cached applications, share-sheet / quick-add,
  biometric unlock. At least push + offline should be in v1 — they are the
  Guideline 4.2 defence.
- Auth via Supabase; store session tokens in SecureStore, never AsyncStorage.
  Gmail OAuth itself stays server-side: the app opens the system browser for
  Google consent and returns via deep link; Google tokens never touch the device.
- Demo mode / seeded reviewer account with realistic sample applications.

### Phase 3 — Closed testing

- **Play:** personal developer accounts created after 13 November 2023 must run a
  closed test with **at least 12 testers opted in continuously for at least 14
  days** before applying for production access; recruit 15–18 to survive
  dropouts, and expect the production-access review to take up to ~7 days or
  longer. Source:
  <https://support.google.com/googleplay/android-developer/answer/14151465?hl=en-GB>.
  Organisation accounts are exempt from this specific requirement — another
  reason to decide account type in Phase 1.
- **Apple:** TestFlight internal, then external testing (external builds need
  Beta App Review). Collect crash/feedback data; fix before submission.
- Gmail during testing: allowlist testers as OAuth test users (≤100); warn them
  about the unverified-app screen and 7-day refresh-token expiry.

### Phase 4 — Store listings, privacy forms, screenshots

- **Play Data safety form** (required for every app, including test tracks):
  declare collection/sharing per data type, encryption in transit, and account
  deletion (in-app path + public web deletion-request URL). Declare email
  address, user-generated content (application records; Gmail-derived metadata
  if/when enabled), and any identifiers actually collected. Source:
  <https://support.google.com/googleplay/android-developer/answer/10787469>.
- **Apple privacy labels** (App Privacy details in App Store Connect): declare
  data types, whether linked to identity, purposes, and tracking (Oppfolio
  should be "no tracking" — keep it that way; no ad SDKs). Include third-party
  SDK practices. Source: <https://developer.apple.com/support/user-privacy-and-data-use/>.
- Privacy policy URL (both stores), support URL/email, age rating / content
  rating questionnaires, target-audience declarations (Play), export-compliance
  (encryption) answers (Apple).
- **Screenshots:** real device/simulator captures of the actual app with seeded
  demo data — never real user data, never mockups that promise unshipped
  features (especially Gmail sync pre-verification), no store-ranking claims.
  Play needs phone screenshots (min. 2; more is better), a 512×512 icon and a
  1024×500 feature graphic — confirm exact specs in Play Console help at
  submission: <https://support.google.com/googleplay/android-developer/answer/9866151?hl=en-my>.
  Apple needs screenshots for the required iPhone (and iPad, if supported)
  display sizes — confirm current sizes in App Store Connect at submission.

- **Icon assets (SVG-first, PNG TODO):** the repo ships text SVG brand
  assets (`public/logo.svg`, `app/icon.svg`, `public/icons/icon.svg`,
  `public/og-image.svg`) so the app works without binary files. Before
  store submission, generate the raster set from `public/logo.svg`:
  Play 512×512 PNG icon, Apple 1024×1024 app icon, PWA 192/512/maskable
  PNGs, `favicon.ico`, and `apple-icon.png` (180×180 — iOS does not
  support SVG touch icons), then restore those entries in
  `app/layout.tsx`/`app/manifest.ts`. Also export `og-image.png`
  (1200×630) from `public/og-image.svg`, since some social scrapers
  ignore SVG Open Graph images.
- Review notes: demo credentials, how to reach account deletion, explanation of
  Gmail status, and anything a reviewer might otherwise mistake for broken.

### Phase 5 — Submission and release

- Build signed binaries (EAS Build or local), upload (EAS Submit / Transporter /
  Play Console), staged rollout on Play, phased release on iOS.
- Monitor crashes, reviews, and Supabase/Google API quotas; have a rollback /
  halt-rollout plan and a support inbox that is actually read.

### Phase 6 — Gmail public enablement (parallel track, starts in Phase 1)

1. Google Cloud project hygiene: separate dev/prod projects and OAuth clients.
2. Brand verification → restricted-scope verification submission with demo video.
3. CASA security assessment with a Google-approved assessor; remediate findings.
4. Only then: publish consent screen, remove allowlist dependence, update store
   listings/screenshots/privacy forms to advertise Gmail sync, and re-check that
   all three privacy disclosures still match.
5. Budget for **annual** reassessment and for re-verification if scopes change.

## Review risks checklist

- **Wrapper rejection (Apple 4.2):** mitigated by choosing Expo + native features
  (push, offline, biometrics). A Capacitor/WebView build remains the highest-risk
  option; Apple explicitly calls out websites served in an app.
  <https://developer.apple.com/app-store/review/>
- **Broken/incomplete features:** Gmail connect dead-ending for non-allowlisted
  reviewers; placeholder screens; dead links (privacy/support URLs must work).
- **Account deletion:** both stores require it for apps with account creation —
  Apple Guideline 5.1.1(v) (initiate deletion in-app) and Play's account-deletion
  requirement (in-app + web request link in Data safety). Deactivation-only is
  not sufficient. <https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion>
- **Privacy mismatch:** labels/Data safety/privacy policy/OAuth consent telling
  different stories; undisclosed SDK data collection.
- **Misleading metadata:** screenshots/description promising Gmail automation
  before Google verification completes; ranking/superlative claims in graphics.
- **Sign-in rules:** if third-party/social sign-in is added on iOS, check the
  current Sign in with Apple requirement; email/password alone avoids it.
- **Payments:** if paid tiers are added later, digital subscriptions must use
  store billing (Apple IAP / Play Billing) with their commissions — design
  pricing with that in mind; do not link out to web checkout from the app
  without checking current rules.
- **Target API / SDK deadlines:** Play target-API-level and Apple Xcode/SDK
  minimums move annually; check current requirements before each submission.
- **Age rating / target audience:** students include minors in some markets;
  answer questionnaires honestly and consider age-appropriate safeguards.

## Costs summary (confirm all at enrolment)

| Item | Cost | Notes |
|---|---|---|
| Google Play Console | US$25 one-time | Plus identity verification |
| Apple Developer Program | US$99 / year | Local pricing varies; waivers for some org types |
| Expo EAS | Free tier exists; paid plans/usage beyond it | Or build locally (iOS needs a Mac) |
| Google OAuth verification | No Google fee for verification itself | Your time + demo video + domain |
| CASA security assessment | Assessor fees, annual | Get quotes from Google-approved assessors; likely the largest single launch cost |
| Hosting/Supabase | Existing web costs | Mobile adds push (APNs/FCM free) and API load |

## Sources (official)

- Apple Developer Program enrolment/fees: <https://developer.apple.com/programs/enroll/>
- Apple membership help: <https://developer.apple.com/help/account/membership/program-enrollment/>
- Apple App Review (incl. Guideline 4.2 context): <https://developer.apple.com/app-store/review/>
- Apple account deletion 5.1.1(v): <https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion>
- Apple privacy labels: <https://developer.apple.com/support/user-privacy-and-data-use/>
- Play registration fee context: <https://support.google.com/googleplay/android-developer/answer/14659200>
- Play closed-testing requirement: <https://support.google.com/googleplay/android-developer/answer/14151465?hl=en-GB>
- Play Data safety: <https://support.google.com/googleplay/android-developer/answer/10787469>
- Play preview assets: <https://support.google.com/googleplay/android-developer/answer/9866151?hl=en-my>
- Gmail API scopes: <https://developers.google.com/workspace/gmail/api/auth/scopes>
- Restricted-scope verification: <https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification>
- OAuth app states / test users: <https://developers.google.com/identity/protocols/oauth2/production-readiness/overview>
- Expo Build: <https://docs.expo.dev/build/setup/>
- Capacitor installing: <https://capacitorjs.com/docs/v4/getting-started>
