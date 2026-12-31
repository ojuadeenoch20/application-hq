import { createHash } from "node:crypto";
import type { ServiceSupabaseClient } from "@/lib/supabase/server";

/**
 * Security audit events (public.security_events, service-role only).
 *
 * Rules:
 * - Never store tokens, email subjects/snippets, passwords or other PII
 *   in metadata. Event names + small enums/counts only.
 * - user_id has no FK so the trail survives account deletion; on
 *   deletion we anonymise prior rows (user_id/ip nulled) and record a
 *   one-way hash so counts remain auditable without identifying anyone.
 * - Audit failures must never break the user action, but are logged by
 *   error name only.
 */

export type SecurityEvent =
  | "gmail_connect_started"
  | "gmail_connected"
  | "gmail_connect_failed"
  | "gmail_disconnected"
  | "gmail_sync"
  | "gmail_data_deleted"
  | "suggestion_approved"
  | "suggestion_rejected"
  | "discovered_approved"
  | "discovered_dismissed"
  | "settings_changed"
  | "account_deleted"
  | "account_delete_failed"
  | "rate_limited";

export function hashUserId(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 32);
}

export async function recordSecurityEvent(
  db: ServiceSupabaseClient,
  args: {
    userId: string | null;
    event: SecurityEvent;
    ip?: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  try {
    const { error } = await db.from("security_events").insert({
      user_id: args.userId,
      event: args.event,
      ip: args.ip?.slice(0, 64) ?? null,
      metadata: args.metadata ?? {},
    });
    if (error) throw error;
  } catch (error) {
    console.error(
      `[security:audit] ${error instanceof Error ? error.name : "UnknownError"}`,
    );
  }
}

/** Null out identifiers on a user's audit rows (account deletion). */
export async function anonymiseSecurityEvents(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await db
    .from("security_events")
    .update({ user_id: null, ip: null })
    .eq("user_id", userId);
  if (error) throw new Error("Failed to anonymise audit events.");
}
