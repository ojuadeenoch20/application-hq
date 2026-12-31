import { NextResponse } from "next/server";
import { getGmailConfig } from "@/lib/gmail/config";
import { errorResponse, requireAuth } from "@/lib/gmail/http";
import { getConnection, getSettings } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/gmail/status
 * Connection + settings summary for the UI. Never includes token material.
 */
export async function GET() {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { user, db } = auth.ctx;

    const config = getGmailConfig();
    const [connection, settings, pending, events, discovered] = await Promise.all([
      getConnection(db, user.id),
      getSettings(db, user.id),
      db
        .from("suggested_updates")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .eq("status", "pending"),
      db
        .from("email_events")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id),
      db
        .from("suggested_applications")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .eq("status", "pending"),
    ]);

    return NextResponse.json({
      configured: config.configured,
      demoMode: config.demoMode,
      missing: config.missing,
      connected: Boolean(connection),
      gmailAddress: connection?.gmail_address ?? null,
      connectedAt: connection?.connected_at ?? null,
      lastSyncedAt: connection?.last_synced_at ?? null,
      scopes: connection?.scopes ?? null,
      settings,
      pendingSuggestions: pending.count ?? 0,
      pendingDiscovered: discovered.error ? 0 : (discovered.count ?? 0),
      emailEvents: events.count ?? 0,
    });
  } catch (error) {
    return errorResponse("status", error);
  }
}
