import { NextResponse, type NextRequest } from "next/server";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import { assertOnlyKeys, readJsonBody } from "@/lib/security/validate";
import { getSettings, updateSettings } from "@/lib/gmail/repository";
import type { UserGmailSettings } from "@/lib/gmail/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/gmail/settings
 * PUT/PATCH /api/gmail/settings
 *   { autoApplyEnabled?: boolean, autoApplyThreshold?: number (0.5..1),
 *     retentionDays?: number (30..3650), lookbackDays?: 15 | 30 | 90 }
 * Auto-apply defaults OFF ("always ask"); enabling it is an explicit
 * opt-in and still requires high combined confidence per email.
 */
export async function GET() {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const settings = await getSettings(auth.ctx.db, auth.ctx.user.id);
    return NextResponse.json({ settings });
  } catch (error) {
    return errorResponse("settings", error);
  }
}

async function update(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "settingsUpdate",
    });
    if (limited) return limited;
    const raw = await readJsonBody(request);
    assertOnlyKeys(raw, ["autoApplyEnabled", "autoApplyThreshold", "retentionDays", "lookbackDays"]);
    const body = raw as Partial<UserGmailSettings>;
    const patch: Partial<UserGmailSettings> = {};
    if (body.autoApplyEnabled !== undefined) {
      if (typeof body.autoApplyEnabled !== "boolean") {
        return NextResponse.json(
          { error: "autoApplyEnabled must be a boolean." },
          { status: 400 },
        );
      }
      patch.autoApplyEnabled = body.autoApplyEnabled;
    }
    if (body.autoApplyThreshold !== undefined) {
      if (
        typeof body.autoApplyThreshold !== "number" ||
        !Number.isFinite(body.autoApplyThreshold) ||
        body.autoApplyThreshold < 0.5 ||
        body.autoApplyThreshold > 1
      ) {
        return NextResponse.json(
          { error: "autoApplyThreshold must be a number between 0.5 and 1." },
          { status: 400 },
        );
      }
      patch.autoApplyThreshold = body.autoApplyThreshold;
    }
    if (body.retentionDays !== undefined) {
      if (
        typeof body.retentionDays !== "number" ||
        !Number.isInteger(body.retentionDays) ||
        body.retentionDays < 30 ||
        body.retentionDays > 3650
      ) {
        return NextResponse.json(
          { error: "retentionDays must be a number between 30 and 3650." },
          { status: 400 },
        );
      }
      patch.retentionDays = body.retentionDays;
    }
    if (body.lookbackDays !== undefined) {
      if (![15, 30, 90].includes(body.lookbackDays)) {
        return NextResponse.json(
          { error: "lookbackDays must be 15, 30 or 90." },
          { status: 400 },
        );
      }
      patch.lookbackDays = body.lookbackDays;
    }
    const settings = await updateSettings(auth.ctx.db, auth.ctx.user.id, patch);
    await recordSecurityEvent(auth.ctx.db, {
      userId: auth.ctx.user.id,
      event: "settings_changed",
      ip: clientIp(request),
      metadata: {
        autoApplyEnabled: settings.autoApplyEnabled,
        retentionDays: settings.retentionDays,
        lookbackDays: settings.lookbackDays,
      },
    });
    return NextResponse.json({ settings });
  } catch (error) {
    return errorResponse("settings", error);
  }
}

export const PUT = update;
export const PATCH = update;
