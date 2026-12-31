/**
 * Environment configuration for the Gmail integration.
 *
 * Required for real Gmail sync (server-only; never prefix with NEXT_PUBLIC_):
 *   GOOGLE_CLIENT_ID
 *   GOOGLE_CLIENT_SECRET
 *   GOOGLE_REDIRECT_URI      e.g. https://your-app.example/api/gmail/callback
 *   TOKEN_ENCRYPTION_KEY     32-byte key, base64 or hex
 *                            (generate: `openssl rand -base64 32`)
 *   SUPABASE_SERVICE_ROLE_KEY  server-only; required to read/write the
 *                            token table, which is revoked from anon and
 *                            authenticated roles (see supabase/schema.sql)
 *
 * When Google credentials are absent the integration runs in demo mode:
 * connect/sync report `demo: true` and sync can process bundled sample
 * emails so the full parser/matcher/suggestion flow can be exercised
 * without real credentials.
 */

export interface GmailConfig {
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
  tokenEncryptionKey: string | null;
  /** Names of missing env vars (names only — never values). */
  missing: string[];
  configured: boolean;
  demoMode: boolean;
}

const REQUIRED = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "TOKEN_ENCRYPTION_KEY",
] as const;

export function getGmailConfig(
  env: Record<string, string | undefined> = process.env,
): GmailConfig {
  const values: Record<(typeof REQUIRED)[number], string | null> = {
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID?.trim() || null,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET?.trim() || null,
    GOOGLE_REDIRECT_URI: env.GOOGLE_REDIRECT_URI?.trim() || null,
    TOKEN_ENCRYPTION_KEY: env.TOKEN_ENCRYPTION_KEY?.trim() || null,
  };
  const missing = REQUIRED.filter((name) => !values[name]);
  const configured = missing.length === 0;
  return {
    clientId: values.GOOGLE_CLIENT_ID,
    clientSecret: values.GOOGLE_CLIENT_SECRET,
    redirectUri: values.GOOGLE_REDIRECT_URI,
    tokenEncryptionKey: values.TOKEN_ENCRYPTION_KEY,
    missing: [...missing],
    configured,
    demoMode: !configured,
  };
}

export class GmailNotConfiguredError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(
      `Gmail integration is not configured (missing: ${missing.join(", ")}). ` +
        "Running in demo mode.",
    );
    this.name = "GmailNotConfiguredError";
    this.missing = missing;
  }
}

export interface ConfiguredGmailConfig extends GmailConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tokenEncryptionKey: string;
  configured: true;
  demoMode: false;
}

export function requireGmailConfig(
  env: Record<string, string | undefined> = process.env,
): ConfiguredGmailConfig {
  const config = getGmailConfig(env);
  if (!config.configured) throw new GmailNotConfiguredError(config.missing);
  return config as ConfiguredGmailConfig;
}
