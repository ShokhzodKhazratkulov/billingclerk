/**
 * POST /api/inspect/save — public partial field save for the link's phase
 * (eBOL v1, Phase 1b). Body: {token, …inspectionSaveSchema} — odometer,
 * conditions array, comments/exception, party name/phone, delivery counters.
 *
 * No session: the token is the credential, resolved FIRST; any dead state is a
 * uniform 404 (no state leak on mutation routes — the page learns liveness
 * from GET /state). The phase-signed guard (C-2) is the updateMany WHERE inside
 * applyInspectionSave — atomic, not display-only — so a signed phase answers
 * 409 no matter what the UI showed.
 */
import { NextRequest, NextResponse } from "next/server";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { parseOr400, inspectionSaveSchema } from "@/lib/validation";
import { applyInspectionSave, resolveInspectionToken } from "@/lib/inspection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body: unknown = await request.json().catch(() => null);
    const token = (body as { token?: unknown } | null)?.token;
    const resolved = await resolveInspectionToken(typeof token === "string" ? token : null);
    if (resolved.state !== "ok") {
      return NextResponse.json({ error: "Invalid or expired link" }, { status: 404 });
    }
    const rl = await checkRateLimit("inspect", resolved.tokenId);
    if (!rl.ok) return rateLimitedResponse(rl);

    // token is an unknown key to the schema and is stripped by parsing.
    const parsed = parseOr400(inspectionSaveSchema, body);
    if (parsed instanceof NextResponse) return parsed;

    const result = await withOrg(resolved.orgId, (tx) =>
      applyInspectionSave(resolved.orgId, resolved.inspectionId, resolved.phase, parsed, tx)
    );
    if (!result.ok) {
      return NextResponse.json({ error: "This phase has already been signed." }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.inspect.save" });
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
