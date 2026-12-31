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
import { resolveSuggestion } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/gmail/suggestions/:id  { action: "approve" | "reject" }
 * Approve applies the proposed status to the application; reject leaves
 * it unchanged. Either way an activity-timeline entry records the
 * decision and its source email.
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
    if (body.action !== "approve" && body.action !== "reject") {
      return NextResponse.json(
        { error: 'Body must be { "action": "approve" | "reject" }.' },
        { status: 400 },
      );
    }
    const result = await resolveSuggestion(
      auth.ctx.db,
      auth.ctx.user.id,
      id,
      body.action as "approve" | "reject",
    );
    await recordSecurityEvent(auth.ctx.db, {
      userId: auth.ctx.user.id,
      event:
        body.action === "approve"
          ? "suggestion_approved"
          : "suggestion_rejected",
      ip: clientIp(request),
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse("suggestions/resolve", error);
  }
}
