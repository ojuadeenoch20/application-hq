import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, requireAuth } from "@/lib/gmail/http";
import { listActivity } from "@/lib/gmail/repository";
import { assertUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/gmail/activity[?applicationId=...]
 * Activity timeline (newest first). Gmail-sourced entries carry the
 * gmail_message_id of the source email for traceability.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const rawApplicationId =
      request.nextUrl.searchParams.get("applicationId") ?? undefined;
    const applicationId =
      rawApplicationId === undefined
        ? undefined
        : assertUuid(rawApplicationId, "applicationId");
    const activity = await listActivity(
      auth.ctx.db,
      auth.ctx.user.id,
      applicationId,
    );
    return NextResponse.json({ activity });
  } catch (error) {
    return errorResponse("activity", error);
  }
}
