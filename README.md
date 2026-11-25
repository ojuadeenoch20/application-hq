# Application HQ — MVP starter

A first implementation for a multi-user opportunity tracker.

## Included
- Responsive Next.js interface
- Supabase email/password authentication
- Application create/list/status update/delete
- Dashboard counts and deadline summary
- JSON data export
- Draft privacy notice
- PostgreSQL Row Level Security policies

## Excluded on purpose
Gmail, AI email parsing, CV/file uploads, billing, team accounts, admin dashboard and automatic reminders. These require additional threat modelling and privacy/security work.

## Run locally
Requirements: Node.js 20.9+, npm, and a Supabase project.

1. Extract this ZIP and open a terminal in the project folder.
2. Run `npm install`.
3. In a new Supabase project, open SQL Editor and run `supabase/schema.sql`.
4. Copy `.env.example` to `.env.local`.
5. Fill in the Supabase Project URL and publishable/anon key.
6. Configure the Supabase Auth site URL for local development: `http://localhost:3000`.
7. Run `npm run dev` and open `http://localhost:3000`.

## Security warnings
- This is a development starter, not production-ready or independently audited.
- The publishable/anon key may be used in the browser; it is not a secret. RLS is the data-access boundary.
- Never expose a Supabase service_role/secret key in frontend code or `NEXT_PUBLIC_` variables.
- Do not use real or sensitive personal information until RLS has been tested.
- Create two test users and verify user A cannot read, change or delete user B's records.
- Enable appropriate email confirmation and authentication protections before launch.
- The privacy notice is a draft, not legal advice. Complete it with the real data controller, lawful bases, processors, hosting regions, transfers, retention, rights process and contact details. Obtain qualified review.
- Account deletion, full edit workflow, audit monitoring, backup/restore testing, rate limiting, CSP review, incident response and independent security assessment remain launch requirements.
- Use OWASP ASVS 5.0.0 as a security verification baseline.
- Never describe the product as unhackable.

## Next milestones
1. Verify authentication and RLS isolation.
2. Implement account deletion safely via a protected server-side workflow.
3. Add edit details and input validation.
4. Add tests, monitoring, backup and recovery procedures.
5. Complete privacy/legal review and security assessment.
6. Design Gmail OAuth only after the above work is complete.
