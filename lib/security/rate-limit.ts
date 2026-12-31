/**
 * In-memory fixed-window rate limiter.
 *
 * IMPORTANT: state lives in this process only. That is correct for a
 * single-instance deployment, but before running multiple instances
 * (or serverless regions) move this to Redis/Upstash so limits are
 * shared. Keys are opaque strings (user id / IP / route bucket) — never
 * put tokens or email content in a key.
 */

interface WindowState {
  count: number;
  resetAt: number;
}

const windows = new Map<string, WindowState>();
const MAX_KEYS = 50_000;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  // Opportunistic prune so the map cannot grow without bound.
  if (windows.size > MAX_KEYS) {
    for (const [k, v] of windows) {
      if (v.resetAt <= now) windows.delete(k);
    }
  }
  const existing = windows.get(key);
  if (!existing || existing.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, limit, remaining: limit - 1, retryAfterSeconds: 0 };
  }
  existing.count += 1;
  const allowed = existing.count <= limit;
  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - existing.count),
    retryAfterSeconds: allowed
      ? 0
      : Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

/** Test helper — clears all limiter state. */
export function resetRateLimits(): void {
  windows.clear();
}

/** Best-effort client IP from proxy headers (first hop only). */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return request.headers.get("x-real-ip")?.slice(0, 64) || "unknown";
}

export const RATE_LIMITS = {
  /** Gmail sync is expensive and hits Google quota. */
  gmailSync: { limit: 6, windowMs: 60_000 },
  gmailConnect: { limit: 10, windowMs: 10 * 60_000 },
  gmailCallback: { limit: 20, windowMs: 10 * 60_000 },
  suggestionResolve: { limit: 60, windowMs: 60_000 },
  settingsUpdate: { limit: 30, windowMs: 60_000 },
  deleteData: { limit: 5, windowMs: 60 * 60_000 },
  accountDelete: { limit: 3, windowMs: 60 * 60_000 },
  /** Generic per-IP ceiling for all /api/gmail/* routes. */
  gmailIp: { limit: 120, windowMs: 60_000 },
} as const;
