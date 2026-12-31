import { NextResponse } from "next/server";
import { errorResponse, requireAuth } from "@/lib/gmail/http";
import { listPendingSuggestions } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/gmail/suggestions — pending suggested status updates. */
export async function GET() {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const suggestions = await listPendingSuggestions(
      auth.ctx.db,
      auth.ctx.user.id,
    );
    return NextResponse.json({ suggestions });
  } catch (error) {
    return errorResponse("suggestions", error);
  }
}
