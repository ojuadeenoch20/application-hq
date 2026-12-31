import { NextResponse, type NextRequest } from "next/server";
import { getGmailConfig } from "@/lib/gmail/config";
import { decryptToken, encryptToken } from "@/lib/gmail/crypto";
import { DEMO_EMAILS } from "@/lib/gmail/demo";
import { fetchRecruitingEmails } from "@/lib/gmail/gmail-api";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import { assertOnlyKeys, readJsonBody } from "@/lib/security/validate";
import { refreshAccessToken } from "@/lib/gmail/oauth";
import {
  applyRetention,
  createSyncStore,
  getConnection,
  getSettings,
  markSynced,
  updateConnectionTokens,
} from "@/lib/gmail/repository";
import { runSync } from "@/lib/gmail/sync";
import type { EmailMetadata } from "@/lib/gmail/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/gmail/sync  { demo?: boolean, maxResults?: number }
 * Scan window comes from the user's lookback setting (15/30/90 days,
 * default 15) and is passed to Gmail as newer_than:Nd.
 *
 * Real mode: decrypts the stored token server-side (refreshing if
 * expired), fetches metadata for likely recruiting mail, then runs the
 * parse -> match -> suggest/auto-apply pipeline. Idempotent: re-syncing
 * the same mailbox creates no duplicate events or suggestions.
 *
 * Demo mode (explicit `demo: true`, or Google credentials unconfigured):
 * runs the identical pipeline over bundled sample emails.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { user, db } = auth.ctx;

    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "gmailSync",
    });
    if (limited) return limited;
    const body = await readJsonBody(request, { allowEmpty: true });
    assertOnlyKeys(body, ["demo", "maxResults"]);
    if (body.demo !== undefined && typeof body.demo !== "boolean") {
      return NextResponse.json({ error: "demo must be a boolean." }, { status: 400 });
    }
    if (
      body.maxResults !== undefined &&
      (typeof body.maxResults !== "number" ||
        !Number.isInteger(body.maxResults) ||
        body.maxResults < 1 ||
        body.maxResults > 100)
    ) {
      return NextResponse.json(
        { error: "maxResults must be an integer between 1 and 100." },
        { status: 400 },
      );
    }
    const config = getGmailConfig();
    const demo = body.demo === true || !config.configured;
    const settings = await getSettings(db, user.id);
    const maxResults =
      (body.maxResults as number | undefined) ??
      (settings.lookbackDays === 90 ? 100 : settings.lookbackDays === 30 ? 75 : 50);

    let emails: EmailMetadata[];
    if (demo) {
      emails = DEMO_EMAILS;
    } else {
      const connection = await getConnection(db, user.id);
      if (!connection) {
        return NextResponse.json(
          { error: "Gmail is not connected.", code: "not_connected" },
          { status: 409 },
        );
      }
      let accessToken = decryptToken(connection.encrypted_access_token);
      const expiresAt = connection.token_expires_at
        ? Date.parse(connection.token_expires_at)
        : 0;
      if (expiresAt <= Date.now() + 60_000) {
        if (!connection.encrypted_refresh_token) {
          return NextResponse.json(
            {
              error: "Gmail access expired; please reconnect.",
              code: "reconnect_required",
            },
            { status: 409 },
          );
        }
        const refreshed = await refreshAccessToken({
          refreshToken: decryptToken(connection.encrypted_refresh_token),
        });
        accessToken = refreshed.accessToken;
        await updateConnectionTokens(db, user.id, {
          encryptedAccessToken: encryptToken(refreshed.accessToken),
          encryptedRefreshToken: refreshed.refreshToken
            ? encryptToken(refreshed.refreshToken)
            : connection.encrypted_refresh_token,
          tokenExpiresAt: refreshed.expiresAt,
        });
      }
      emails = await fetchRecruitingEmails({
        accessToken,
        maxResults,
        daysBack: settings.lookbackDays,
      });
    }

    const summary = await runSync({
      userId: user.id,
      emails,
      store: createSyncStore(db),
      demo,
    });

    if (!demo) await markSynced(db, user.id);
    const retentionDeleted = await applyRetention(
      db,
      user.id,
      settings.retentionDays,
    ).catch(() => 0);

    await recordSecurityEvent(db, {
      userId: user.id,
      event: "gmail_sync",
      ip: clientIp(request),
      metadata: {
        demo,
        scanned: summary.scanned,
        suggestionsCreated: summary.suggestionsCreated,
        autoApplied: summary.autoApplied,
        discoveredCreated: summary.discoveredCreated,
        lookbackDays: summary.lookbackDays,
      },
    });
    return NextResponse.json({ ...summary, retentionDeleted });
  } catch (error) {
    return errorResponse("sync", error);
  }
}
