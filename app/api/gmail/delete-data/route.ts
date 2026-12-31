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
import { assertOnlyKeys, readJsonBody } from "@/lib/security/validate";
import { revokeToken } from "@/lib/gmail/oauth";
import { deleteAllGmailData, getConnection } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST/DELETE /api/gmail/delete-data  { confirm: true }
 * Revokes Google access (best-effort) and deletes ALL Gmail-derived data:
 * connection + encrypted tokens, email-event metadata, suggestions, and
 * gmail/demo activity entries. Tracked applications are not deleted.
 */
async function handler(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { user, db } = auth.ctx;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "deleteData",
    });
    if (limited) return limited;

    const body = await readJsonBody(request, { allowEmpty: true });
    assertOnlyKeys(body, ["confirm"]);
    if (body.confirm !== true) {
      return NextResponse.json(
        { error: 'Send { "confirm": true } to delete all Gmail data.' },
        { status: 400 },
      );
    }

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

    const deleted = await deleteAllGmailData(db, user.id);
    await recordSecurityEvent(db, {
      userId: user.id,
      event: "gmail_data_deleted",
      ip: clientIp(request),
      metadata: { revokedAtGoogle: revoked },
    });
    return NextResponse.json({ deleted, revokedAtGoogle: revoked });
  } catch (error) {
    return errorResponse("delete-data", error);
  }
}

export const POST = handler;
export const DELETE = handler;
