import { loadKeyring } from "@/lib/gmail/crypto";

/**
 * Fail-closed production configuration checks.
 *
 * Demo-only deployments (no Supabase/Google env at all) are allowed to
 * boot so the demo can be hosted, but a *partially* configured or
 * placeholder/weak production config must never serve traffic:
 * - any env value still containing a YOUR_ placeholder
 * - Supabase configured without the service-role key (Gmail routes
 *   would 503 and, worse, tempt unsafe workarounds)
 * - Google OAuth partially configured, non-HTTPS redirect in prod,
 *   or an encryption key that doesn't parse as 32 bytes
 * - NEXT_PUBLIC_SITE_URL non-HTTPS in prod (when set)
 *
 * Error messages name variables only — never values.
 */

const PLACEHOLDER_RE = /YOUR_|CHANGE_ME|placeholder/i;

const CHECKED = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "TOKEN_ENCRYPTION_KEY",
  "TOKEN_ENCRYPTION_KEY_PREVIOUS",
  "NEXT_PUBLIC_SITE_URL",
] as const;

const GOOGLE_VARS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "TOKEN_ENCRYPTION_KEY",
] as const;

export function productionConfigProblems(
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (env.NODE_ENV !== "production") return [];
  const problems: string[] = [];
  const get = (name: string) => env[name]?.trim() || null;

  for (const name of CHECKED) {
    const value = get(name);
    if (value && PLACEHOLDER_RE.test(value)) {
      problems.push(`${name} still contains a placeholder value`);
    }
  }

  const supabaseUrl = get("NEXT_PUBLIC_SUPABASE_URL");
  if (supabaseUrl) {
    if (!supabaseUrl.startsWith("https://")) {
      problems.push("NEXT_PUBLIC_SUPABASE_URL must be https in production");
    }
    if (!get("NEXT_PUBLIC_SUPABASE_ANON_KEY")) {
      problems.push("NEXT_PUBLIC_SUPABASE_ANON_KEY is missing");
    }
    if (!get("SUPABASE_SERVICE_ROLE_KEY")) {
      problems.push(
        "SUPABASE_SERVICE_ROLE_KEY is missing (required server-side)",
      );
    }
  }

  const googlePresent = GOOGLE_VARS.filter((name) => get(name));
  if (googlePresent.length > 0 && googlePresent.length < GOOGLE_VARS.length) {
    const missing = GOOGLE_VARS.filter((name) => !get(name));
    problems.push(
      `Gmail integration partially configured; missing: ${missing.join(", ")}`,
    );
  }
  if (googlePresent.length === GOOGLE_VARS.length) {
    const redirect = get("GOOGLE_REDIRECT_URI") ?? "";
    if (!redirect.startsWith("https://")) {
      problems.push("GOOGLE_REDIRECT_URI must be https in production");
    }
    try {
      loadKeyring(env);
    } catch {
      problems.push(
        "TOKEN_ENCRYPTION_KEY (or previous/old keys) is not a valid 32-byte key",
      );
    }
  }

  const siteUrl = get("NEXT_PUBLIC_SITE_URL");
  if (siteUrl && !siteUrl.startsWith("https://")) {
    problems.push("NEXT_PUBLIC_SITE_URL must be https in production");
  }
  return problems;
}

export function assertProductionConfig(
  env: Record<string, string | undefined> = process.env,
): void {
  const problems = productionConfigProblems(env);
  if (problems.length > 0) {
    throw new Error(
      "Refusing to start with unsafe production configuration:\n- " +
        problems.join("\n- "),
    );
  }
}
