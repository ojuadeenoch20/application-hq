import { NextResponse, type NextRequest } from "next/server";
import { getGmailConfig } from "@/lib/gmail/config";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  OAUTH_STATE_COOKIE,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import { buildAuthorizationUrl, generateOAuthState } from "@/lib/gmail/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


/**
 * GET /api/gmail/connect
 * Returns { authorizationUrl } for the client to navigate to, and sets an
 * httpOnly state cookie that the callback verifies (CSRF protection).
 * With `?redirect=1` it redirects straight to Google instead.
 * In demo mode (no Google credentials) returns { demo: true, missing }.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "gmailConnect",
    });
    if (limited) return limited;

    const config = getGmailConfig();
    if (!config.configured) {
      return NextResponse.json({
        demo: true,
        configured: false,
        missing: config.missing,
        authorizationUrl: null,
        message:
          "Google credentials are not configured; Gmail is in demo mode. " +
          "Use POST /api/gmail/sync with { \"demo\": true } to try sample emails.",
      });
    }

    await recordSecurityEvent(auth.ctx.db, {
      userId: auth.ctx.user.id,
      event: "gmail_connect_started",
      ip: clientIp(request),
    });
    const state = generateOAuthState();
    const authorizationUrl = buildAuthorizationUrl({
      state,
      loginHint: auth.ctx.user.email ?? undefined,
    });

    const response =
      request.nextUrl.searchParams.get("redirect") === "1"
        ? NextResponse.redirect(authorizationUrl)
        : NextResponse.json({ demo: false, configured: true, authorizationUrl });

    response.cookies.set(OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/gmail",
      maxAge: 600,
    });
    return response;
  } catch (error) {
    return errorResponse("connect", error);
  }
}
