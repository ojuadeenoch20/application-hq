import { NextResponse } from "next/server";
import { errorResponse, requireAuth } from "@/lib/gmail/http";
import { listPendingDiscovered } from "@/lib/gmail/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/gmail/discovered — pending "found in your inbox" application
 * suggestions discovered from unmatched recruiting email. Nothing here
 * is tracked until the user approves it.
 */
export async function GET() {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const discovered = await listPendingDiscovered(
      auth.ctx.db,
      auth.ctx.user.id,
    );
    return NextResponse.json({ discovered });
  } catch (error) {
    return errorResponse("discovered", error);
  }
}
