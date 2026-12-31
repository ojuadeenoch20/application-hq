import { NextResponse, type NextRequest } from "next/server";
import { getGmailConfig } from "@/lib/gmail/config";
import { decryptToken } from "@/lib/gmail/crypto";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import { revokeToken } from "@/lib/gmail/oauth";
import { deleteConnection, getConnection } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/gmail/disconnect
 * Revokes the token at Google (best-effort) and deletes the stored
 * connection. Email events/suggestions/activity are kept so the timeline
 * stays meaningful; use POST /api/gmail/delete-data to remove those too.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { user, db } = auth.ctx;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "gmailConnect",
    });
    if (limited) return limited;

    const connection = await getConnection(db, user.id);
    let revoked = false;
    if (connection && getGmailConfig().configured) {
      const encrypted =
        connection.encrypted_refresh_token ?? connection.encrypted_access_token;
      try {
        revoked = await revokeToken({ token: decryptToken(encrypted) });
      } catch {
        revoked = false;
      }
    }
    // Always delete locally, even if Google revocation failed: the app
    // must never keep tokens the user asked to disconnect.
    await deleteConnection(db, user.id);
    await recordSecurityEvent(db, {
      userId: user.id,
      event: "gmail_disconnected",
      ip: clientIp(request),
      metadata: { revokedAtGoogle: revoked },
    });
    return NextResponse.json({ disconnected: true, revokedAtGoogle: revoked });
  } catch (error) {
    return errorResponse("disconnect", error);
  }
}
