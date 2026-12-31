import { NextResponse, type NextRequest } from "next/server";
import {
  clientIp,
  enforceRateLimit,
  errorResponse,
  requireAuth,
} from "@/lib/gmail/http";
import { recordSecurityEvent } from "@/lib/security/audit";
import {
  assertOnlyKeys,
  assertUuid,
  readJsonBody,
} from "@/lib/security/validate";
import { resolveDiscovered } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/gmail/discovered/:id  { action: "approve" | "dismiss" }
 * Approve creates the tracked application from the discovered
 * suggestion; dismiss records the decision so sync never re-suggests
 * the same company + role.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const limited = await enforceRateLimit({
      request,
      ctx: auth.ctx,
      bucket: "suggestionResolve",
    });
    if (limited) return limited;
    const { id: rawId } = await params;
    const id = assertUuid(rawId, "id");
    const body = await readJsonBody(request);
    assertOnlyKeys(body, ["action"]);
    if (body.action !== "approve" && body.action !== "dismiss") {
      return NextResponse.json(
        { error: 'Body must be { "action": "approve" | "dismiss" }.' },
        { status: 400 },
      );
    }
    const result = await resolveDiscovered(
      auth.ctx.db,
      auth.ctx.user.id,
      id,
      body.action as "approve" | "dismiss",
    );
    await recordSecurityEvent(auth.ctx.db, {
      userId: auth.ctx.user.id,
      event:
        body.action === "approve"
          ? "discovered_approved"
          : "discovered_dismissed",
      ip: clientIp(request),
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse("discovered/resolve", error);
  }
}
