import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy notice (draft) — Oppfolio",
  description:
    "How Oppfolio handles your account, application records and optional read-only Gmail access.",
};

export default function Privacy() {
  return (
    <main className="legal">
      <a className="back-link" href="/">← Back to Oppfolio</a>
      <div className="legal-card">
        <p className="eyebrow">Privacy</p>
        <h1>Privacy notice — development draft</h1>
        <div className="warning" role="note">
          <b>Not approved for publication.</b> This draft describes how Oppfolio is being built to
          handle data, including optional Gmail access. Do not collect real users&apos; sensitive
          information until the operator, processors, retention rules, contact details, Google
          verification and legal review below are completed.
        </div>

        <h2>What Oppfolio does</h2>
        <p>
          Oppfolio helps you track jobs, internships, scholarships, fellowships, grants and
          competitions: titles, organisations, categories, statuses, deadlines and next actions that
          you enter yourself. Optionally, you can connect Gmail so the app can spot recruiting emails
          (interview invitations, assessments, offers, rejections) and <b>suggest</b> status updates.
          By default nothing changes until you approve a suggestion; an optional auto-update setting
          (off by default) can apply very high-confidence matches automatically.
        </p>

        <h2>Information we process</h2>
        <ul>
          <li><b>Account information:</b> your email address and authentication data, handled by our auth/database provider (Supabase).</li>
          <li><b>Application records:</b> the opportunity details listed above, visible only to your account (enforced with database row-level security, which must be enabled and tested before launch).</li>
          <li><b>Gmail data (only if you connect Gmail):</b> read-only access via Google OAuth. Matching is metadata-first — sender, subject line, date and a short snippet — used to match an email to one of your applications and explain the suggestion. Full message bodies are not intended to be stored.</li>
          <li><b>Demo mode:</b> sample data that lives only in your browser tab. It is never sent to our servers or mixed with a real account.</li>
        </ul>
        <p>
          We never ask for your email-provider password. Gmail connection happens on Google&apos;s own
          consent screen, and we request the narrowest read-only scope that supports the feature
          (<code>gmail.readonly</code> or narrower if sufficient).
        </p>

        <h2>How Gmail data is used — and not used</h2>
        <ul>
          <li>Used solely to detect application-related updates and present suggested status changes to you.</li>
          <li>Never sold, never used for advertising or profiling, and never read by humans except where you explicitly ask for support, where required for security, or where required by law.</li>
          <li>Not used to train generalised AI/ML models. Any automated matching runs only to provide the feature you turned on.</li>
          <li>These commitments are intended to align with the Google API Services User Data Policy, including its Limited Use requirements.</li>
        </ul>

        <h2>Retention</h2>
        <p>
          Draft retention rules to confirm before launch: application records are kept until you delete
          them or your account; Gmail-derived suggestion metadata (sender, subject, snippet, match
          reasoning) is kept only as long as needed to show and audit the suggestion, then deleted or
          anonymised; OAuth tokens are deleted on disconnect. Exact periods, backup handling and
          deletion timelines must be finalised and stated here before real users connect Gmail.
        </p>

        <h2>Disconnecting and deleting</h2>
        <ul>
          <li><b>Disconnect Gmail anytime</b> from the Gmail or Settings tab. Disconnecting revokes our stored tokens and stops all future reading immediately. You can also revoke access at any time in your Google Account&apos;s third-party access/permissions page.</li>
          <li><b>Export your data</b> as JSON from Settings whenever you like.</li>
          <li><b>Delete your data:</b> individual applications can be deleted in the app. A complete, self-serve account-deletion workflow (account, application records, Gmail tokens and suggestion metadata) must be implemented and tested before public launch; until then, deletion requests go through the support contact to be named below.</li>
        </ul>

        <h2>Google verification</h2>
        <p>
          Gmail read-only access is a restricted Google API scope. Before Oppfolio can offer Gmail
          connection to the public, the app must complete Google&apos;s OAuth verification (and, for
          restricted scopes, potentially an independent security assessment) and publish this notice at
          a stable URL. Until verification is complete, Gmail connection may be limited to test users
          and may show Google&apos;s &ldquo;unverified app&rdquo; warning. The demo mode exists so anyone
          can preview the experience without granting any access.
        </p>

        <h2>Storage and security</h2>
        <p>
          The planned database/auth provider is Supabase; hosting and sub-processors must be listed here
          before launch, along with hosting locations and any international transfers. Appropriate
          safeguards (encryption in transit, access controls, row-level security) will be used, but no
          online service can guarantee absolute security.
        </p>

        <h2>Your rights and choices</h2>
        <p>
          Depending on where you live, you may have rights to access, correct, export, restrict or erase
          your personal data, and to complain to a data-protection authority. The final notice must name
          the data controller, lawful bases for each kind of processing, the support/privacy contact,
          complaint route and effective date.
        </p>

        <h2>Before launch checklist</h2>
        <ul>
          <li>Identify the data controller/operator and a working privacy contact.</li>
          <li>Confirm processors (Supabase, hosting), regions, transfers and retention periods.</li>
          <li>Complete Google OAuth verification for the Gmail scope actually requested.</li>
          <li>Implement and test account deletion end-to-end, including Gmail token revocation.</li>
          <li>Obtain qualified privacy/legal review for the jurisdictions served.</li>
        </ul>
      </div>
      <footer className="footer">Oppfolio · Privacy notice (development draft)</footer>
    </main>
  );
}
