import { randomBytes } from "node:crypto";
import { requireGmailConfig } from "./config";

/**
 * Google OAuth 2.0 (authorization-code flow) for Gmail, server-side only.
 *
 * Scope is the minimum possible: `gmail.readonly`. That still allows
 * reading message metadata/snippets and the account profile email, but
 * never sending, modifying, or deleting mail.
 *
 * `access_type=offline` + `prompt=consent` ensures Google returns a
 * refresh token so sync can run without re-prompting every hour.
 *
 * Tokens returned here must be encrypted (lib/gmail/crypto) before
 * storage and must never be logged or sent to the browser.
 */

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export type FetchFn = typeof fetch;

export interface OAuthTokens {
  accessToken: string;
  /** Present on first consent; may be absent on later grants. */
  refreshToken: string | null;
  expiresAt: string; // ISO-8601
  scope: string;
  tokenType: string;
}

export function generateOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

export function buildAuthorizationUrl(args: {
  state: string;
  loginHint?: string;
  env?: Record<string, string | undefined>;
}): string {
  const config = requireGmailConfig(args.env);
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GMAIL_READONLY_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", args.state);
  if (args.loginHint) url.searchParams.set("login_hint", args.loginHint);
  return url.toString();
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function postToken(
  body: URLSearchParams,
  fetchFn: FetchFn,
): Promise<OAuthTokens> {
  const response = await fetchFn(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !data.access_token) {
    // Error code only — never log the request body (contains secrets/codes).
    throw new Error(
      `Google token request failed (${response.status}${data.error ? `: ${data.error}` : ""}).`,
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: new Date(
      Date.now() + (data.expires_in ?? 3600) * 1000,
    ).toISOString(),
    scope: data.scope ?? GMAIL_READONLY_SCOPE,
    tokenType: data.token_type ?? "Bearer",
  };
}

export async function exchangeCodeForTokens(args: {
  code: string;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
}): Promise<OAuthTokens> {
  const config = requireGmailConfig(args.env);
  return postToken(
    new URLSearchParams({
      code: args.code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }),
    args.fetchFn ?? fetch,
  );
}

export async function refreshAccessToken(args: {
  refreshToken: string;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
}): Promise<OAuthTokens> {
  const config = requireGmailConfig(args.env);
  const tokens = await postToken(
    new URLSearchParams({
      refresh_token: args.refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
    }),
    args.fetchFn ?? fetch,
  );
  // Google normally does not rotate the refresh token; keep the old one.
  return { ...tokens, refreshToken: tokens.refreshToken ?? args.refreshToken };
}

/**
 * Revoke a token at Google (disconnect). Best-effort: callers should still
 * delete the local connection row even if revocation fails (e.g. the token
 * was already revoked), so local state never claims to be connected.
 */
export async function revokeToken(args: {
  token: string;
  fetchFn?: FetchFn;
}): Promise<boolean> {
  try {
    const response = await (args.fetchFn ?? fetch)(REVOKE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: args.token }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
