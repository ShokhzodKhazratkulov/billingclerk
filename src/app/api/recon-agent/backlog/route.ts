/**
 * GET /api/recon-agent/backlog — R12's unparsed-format adapter backlog panel
 * (/decisions/evidence). ADMIN ONLY. Zero-yield `recon_needs_review` cards grouped by
 * sender domain — see evidence-backlog.ts for what this is and why it reads that
 * source (not GmailReconIngestion, which has no sender column).
 *
 * Thin route: auth gate → lib call → return. No pagination — domain cardinality is
 * small (a handful to a few dozen distinct payer domains, not thousands of rows).
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { getUnparsedBacklog } from "@/lib/recon-agent/evidence-backlog";

export const runtime = "nodejs";

export async function GET() {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const groups = await getUnparsedBacklog(org.orgId);
    return NextResponse.json({ groups });
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.backlog.GET" });
    return NextResponse.json({ error: "Failed to fetch the unparsed-format backlog" }, { status: 500 });
  }
}
