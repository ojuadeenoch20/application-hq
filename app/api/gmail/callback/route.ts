import { NextResponse, type NextRequest } from "next/server";
import { getGmailConfig } from "@/lib/gmail/config";
import { decryptToken, encryptToken, safeEqual } from "@/lib/gmail/crypto";
import { getProfile } from "@/lib/gmail/gmail-api";
import {
  clientIp,
  enforceRateLimit,
  OAUTH_STATE_COOKIE,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import { exchangeCodeForTokens } from "@/lib/gmail/oauth";
import { getConnection, upsertConnection } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/gmail/callback?code=...&state=...
 * Google redirects here after consent. Verifies state, exchanges the code
 * server-side, encrypts tokens, and stores them in the service-role-only
 * gmail_connections table. Redirects back to the app with a status flag;
 * no token or error detail ever appears in the URL or logs.
 */
export async function GET(request: NextRequest) {
  const home = (status: string) =>
    NextResponse.redirect(new URL(`/?gmail=${status}`, request.url));

  try {
    if (!getGmailConfig().configured) return home("demo");
    if (request.nextUrl.searchParams.get("error")) return home("cancelled");

    const code = request.nextUrl.searchParams.get("code");
    const state = request.nextUrl.searchParams.get("state");
    const expectedState = request.cookies.get(OAUTH_STATE_COOKIE)?.value;
    if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
      return home("error");
    }

    const auth = await requireAuth();
    if (!auth.ok) return home("error");
    const { user, db } = auth.ctx;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "gmailCallback",
    });
    if (limited) return home("error");

    const tokens = await exchangeCodeForTokens({ code });
    const profile = await getProfile({ accessToken: tokens.accessToken }).catch(
      () => null,
    );

    // Google only sends a refresh token on first consent; preserve the
    // previously stored one if this grant didn't include a new one.
    let refreshToken = tokens.refreshToken;
    if (!refreshToken) {
      const existing = await getConnection(db, user.id);
      if (existing?.encrypted_refresh_token) {
        refreshToken = decryptToken(existing.encrypted_refresh_token);
      }
    }

    await upsertConnection(db, user.id, {
      gmailAddress: profile?.emailAddress ?? null,
      encryptedAccessToken: encryptToken(tokens.accessToken),
      encryptedRefreshToken: refreshToken ? encryptToken(refreshToken) : null,
      tokenExpiresAt: tokens.expiresAt,
      scopes: tokens.scope,
    });

    await recordSecurityEvent(db, {
      userId: user.id,
      event: "gmail_connected",
      ip: clientIp(request),
    });
    const response = home("connected");
    response.cookies.delete(OAUTH_STATE_COOKIE);
    return response;
  } catch {
    // Deliberately no detail: could contain provider error specifics.
    console.error("[gmail:callback] OAuth callback failed");
    return home("error");
  }
}
