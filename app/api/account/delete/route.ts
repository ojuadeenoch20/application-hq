import { NextResponse, type NextRequest } from "next/server";
import { deleteAccount } from "@/lib/account/delete-account";
import { getGmailConfig } from "@/lib/gmail/config";
import { decryptToken } from "@/lib/gmail/crypto";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  requireAuth,
} from "@/lib/gmail/http";
import { revokeToken } from "@/lib/gmail/oauth";
import { getConnection } from "@/lib/gmail/repository";
import { recordSecurityEvent } from "@/lib/security/audit";
import { assertOnlyKeys, readJsonBody } from "@/lib/security/validate";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/account/delete  { confirm: "DELETE", password: string }
 *
 * Irreversible. Requires the typed confirmation AND re-authentication
 * with the account password (email/password is the sign-in method), so
 * a hijacked session alone cannot delete the account. Revokes Gmail at
 * Google, deletes all user data, anonymises audit rows, then deletes
 * the Supabase auth user via the service role.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { user, db } = auth.ctx;

    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "accountDelete",
    });
    if (limited) return limited;

    const body = await readJsonBody(request);
    assertOnlyKeys(body, ["confirm", "password"]);
    if (body.confirm !== "DELETE") {
      return NextResponse.json(
        { error: 'Send { "confirm": "DELETE", "password": "…" } to delete your account.' },
        { status: 400 },
      );
    }
    if (typeof body.password !== "string" || body.password.length === 0) {
      return NextResponse.json(
        { error: "Re-enter your password to confirm deletion." },
        { status: 400 },
      );
    }
    if (!user.email) {
      return NextResponse.json(
        { error: "Account has no email sign-in; contact support to delete it." },
        { status: 400 },
      );
    }

    // Re-authenticate: password must match the signed-in account.
    const supabase = await createServerSupabaseClient();
    const { data: reauth, error: reauthError } =
      await supabase.auth.signInWithPassword({
        email: user.email,
        password: body.password,
      });
    if (reauthError || reauth.user?.id !== user.id) {
      await recordSecurityEvent(db, {
        userId: user.id,
        event: "account_delete_failed",
        ip: clientIp(request),
        metadata: { reason: "reauth_failed" },
      });
      return NextResponse.json(
        { error: "Password confirmation failed." },
        { status: 403 },
      );
    }

    const result = await deleteAccount({
      db,
      userId: user.id,
      ip: clientIp(request),
      revokeGmail: async () => {
        if (!getGmailConfig().configured) return false;
        const connection = await getConnection(db, user.id);
        if (!connection) return false;
        const encrypted =
          connection.encrypted_refresh_token ??
          connection.encrypted_access_token;
        return revokeToken({ token: decryptToken(encrypted) });
      },
      deleteAuthUser: async (userId) => {
        const { error } = await db.auth.admin.deleteUser(userId);
        if (error) throw new Error("Failed to delete auth user.");
      },
    });

    return NextResponse.json({ accountDeleted: true, ...result });
  } catch (error) {
    return errorResponse("account/delete", error);
  }
}
