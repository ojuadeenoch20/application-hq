import { anonymiseSecurityEvents, hashUserId, recordSecurityEvent } from "@/lib/security/audit";
import type { ServiceSupabaseClient } from "@/lib/supabase/server";

/**
 * Self-serve account deletion (App Store / Play Store requirement).
 *
 * Order matters:
 * 1. Revoke Gmail access at Google (best-effort, caller supplies it).
 * 2. Delete Gmail-derived data, activity, applications, settings.
 * 3. Anonymise security audit rows (identifiers nulled).
 * 4. Delete the Supabase auth user (service role) — FK cascades remove
 *    anything left.
 * 5. Record an anonymous `account_deleted` audit event (hashed id only).
 *
 * Dependencies are injected so the flow is unit-testable with mocks.
 */

export interface DeleteAccountDeps {
  db: ServiceSupabaseClient;
  userId: string;
  ip?: string | null;
  /** Best-effort Google token revocation; resolves true if revoked. */
  revokeGmail: () => Promise<boolean>;
  /** Delete the auth user via service role. */
  deleteAuthUser: (userId: string) => Promise<void>;
}

export interface DeleteAccountResult {
  deleted: Record<string, number>;
  revokedAtGoogle: boolean;
}

const TABLES_IN_ORDER = [
  "suggested_applications",
  "suggested_updates",
  "email_events",
  "application_activity",
  "applications",
  "user_settings",
  "gmail_connections",
] as const;

export async function deleteAccount(
  deps: DeleteAccountDeps,
): Promise<DeleteAccountResult> {
  const { db, userId } = deps;

  let revokedAtGoogle = false;
  try {
    revokedAtGoogle = await deps.revokeGmail();
  } catch {
    revokedAtGoogle = false;
  }

  const deleted: Record<string, number> = {};
  for (const table of TABLES_IN_ORDER) {
    const { data, error } = await db
      .from(table)
      .delete()
      .eq("user_id", userId)
      .select(table === "user_settings" ? "user_id" : "id");
    if (error) {
      throw new Error(`Account deletion failed while clearing ${table}.`);
    }
    deleted[table] = Array.isArray(data) ? data.length : 0;
  }

  await anonymiseSecurityEvents(db, userId);
  await deps.deleteAuthUser(userId);

  await recordSecurityEvent(db, {
    userId: null,
    event: "account_deleted",
    ip: null,
    metadata: { userHash: hashUserId(userId), revokedAtGoogle },
  });

  return { deleted, revokedAtGoogle };
}
