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
 * Client-facing errors are generic + a safe error code. Logs carry the
 * route, error class, code and a sanitised message (tokens, secrets,
 * email addresses and long opaque values stripped) so failures are
 * diagnosable without leaking PII.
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

/**
 * Sanitise an error message for server logs: strip anything that could
 * be a token, secret, email address or long opaque value, and cap the
 * length. Provider/DB messages (e.g. PostgREST "permission denied for
 * table applications", Gmail API status) survive so failures are
 * diagnosable from logs alone.
 */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:sb_secret|sb_publishable)_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[jwt]")
    .replace(/\b[A-Za-z0-9_+/=-]{40,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** Map an internal error to a safe, stable code for logs + JSON body. */
export function errorCodeFor(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const gmail = message.match(/Gmail API request failed \((\d{3})\)/);
  if (gmail) return `gmail_api_${gmail[1]}`;
  if (/Google token request failed/i.test(message)) return "google_token";
  if (/permission denied/i.test(message)) return "db_permission";
  if (/does not exist|schema cache|Could not find the table/i.test(message))
    return "db_schema";
  if (/violates .*constraint|duplicate key/i.test(message)) return "db_constraint";
  if (/decrypt|encryption key|unrecognised format/i.test(message))
    return "token_decrypt";
  if (/Failed to (load|store|create|record|save|delete|apply|refresh|update)/i.test(message))
    return "db_error";
  return "internal";
}

export function errorResponse(route: string, error: unknown): NextResponse {
  if (error instanceof ValidationError) {
    return NextResponse.json(
      { error: error.message, code: "validation" },
      { status: 400 },
    );
  }
  const code = errorCodeFor(error);
  const name = error instanceof Error ? error.name : "UnknownError";
  const detail =
    error instanceof Error ? sanitizeErrorMessage(error.message) : "";
  console.error(`[api:${route}] ${name} code=${code} ${detail}`.trim());
  const message = error instanceof Error ? error.message : "";
  // Only safe, pre-written domain messages are surfaced; everything else
  // collapses to a generic error + safe code so internals never leak.
  if (/not found/i.test(message)) {
    return NextResponse.json(
      { error: "Not found.", code: "not_found" },
      { status: 404 },
    );
  }
  if (/already been/i.test(message)) {
    return NextResponse.json(
      { error: "That action has already been completed.", code: "already_done" },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { error: "Something went wrong. Please try again.", code },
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
