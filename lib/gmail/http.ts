import { NextResponse } from "next/server";
import {
  createServiceSupabaseClient,
  getAuthenticatedUser,
  type ServiceSupabaseClient,
} from "@/lib/supabase/server";
import { recordSecurityEvent } from "@/lib/security/audit";
import {
  checkRateLimit,
  clientIp,
  RATE_LIMITS,
} from "@/lib/security/rate-limit";
import { ValidationError } from "@/lib/security/validate";

/**
 * Shared helpers for /api/gmail/* and /api/account/* route handlers.
 * Client-facing errors are generic — provider/internal details, tokens
 * and email content are never returned or logged (route label + error
 * class only).
 */

export const OAUTH_STATE_COOKIE = "gmail_oauth_state";

export interface AuthedContext {
  user: { id: string; email: string | null };
  db: ServiceSupabaseClient;
}

export async function requireAuth(): Promise<
  { ok: true; ctx: AuthedContext } | { ok: false; response: NextResponse }
> {
  let user: { id: string; email: string | null } | null;
  try {
    user = await getAuthenticatedUser();
  } catch {
    // Supabase not configured (demo-only deployment): no session can
    // exist, so treat as signed out rather than leaking a 500.
    user = null;
  }
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not signed in." }, { status: 401 }),
    };
  }
  let db: ServiceSupabaseClient;
  try {
    db = createServiceSupabaseClient();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Server is not configured for this feature." },
        { status: 503 },
      ),
    };
  }
  return { ok: true, ctx: { user, db } };
}

export function errorResponse(route: string, error: unknown): NextResponse {
  if (error instanceof ValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  console.error(
    `[api:${route}] ${error instanceof Error ? error.name : "UnknownError"}`,
  );
  const message = error instanceof Error ? error.message : "";
  // Only safe, pre-written domain messages are surfaced; everything else
  // collapses to a generic error so internals never leak.
  if (/not found/i.test(message)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (/already been/i.test(message)) {
    return NextResponse.json(
      { error: "That action has already been completed." },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { error: "Something went wrong. Please try again." },
    { status: 500 },
  );
}

/**
 * Enforce per-user and per-IP rate limits for a route bucket.
 * Returns a 429 response when limited (and audit-logs it), else null.
 */
export async function enforceRateLimit(args: {
  request: Request;
  ctx: AuthedContext;
  bucket: keyof typeof RATE_LIMITS;
}): Promise<NextResponse | null> {
  const { request, ctx, bucket } = args;
  const ip = clientIp(request);
  const cfg = RATE_LIMITS[bucket];
  const perUser = checkRateLimit(
    `${bucket}:user:${ctx.user.id}`,
    cfg.limit,
    cfg.windowMs,
  );
  const perIp = checkRateLimit(
    `gmailIp:ip:${ip}`,
    RATE_LIMITS.gmailIp.limit,
    RATE_LIMITS.gmailIp.windowMs,
  );
  const limited = !perUser.allowed ? perUser : !perIp.allowed ? perIp : null;
  if (!limited) return null;
  await recordSecurityEvent(ctx.db, {
    userId: ctx.user.id,
    event: "rate_limited",
    ip,
    metadata: { bucket },
  });
  return NextResponse.json(
    { error: "Too many requests. Please wait and try again." },
    {
      status: 429,
      headers: { "Retry-After": String(limited.retryAfterSeconds) },
    },
  );
}

export { clientIp };
