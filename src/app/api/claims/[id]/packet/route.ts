import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { readClaimPacket } from "@/lib/claims/claim-packet-read";
import { CLAIM_LIST_ROLES, claimErrorResponse } from "@/lib/claims/claim-route-support";
import { renderClaimPacketPdf } from "@/lib/pdf/claim-packet-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/claims/[id]/packet — the chargeback packet as application/pdf.
 * 404 when the claim is not this org's; 409 evidence-not-ready when the
 * claim cites an inspection that is still Draft/Voided (the BOL's own C-2
 * rule). A missing frame PNG THROWS in the reader → 500 + captureError,
 * never a packet with a blank diagram (spec §12.5). The bundle carries
 * public/frames via next.config.ts's outputFileTracingIncludes under the
 * ESCAPED route key (R1-F5); the preview-deployment GET is the blocking gate.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_LIST_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const result = await readClaimPacket(org.orgId, id);
    if (result.status === "not_found") return NextResponse.json({ error: "not-found" }, { status: 404 });
    if (result.status === "evidence_not_ready") {
      return NextResponse.json(
        { error: "evidence-not-ready", message: "The cited inspection is not signed yet (or was voided); the packet has no evidence to print." },
        { status: 409 }
      );
    }
    const pdf = await renderClaimPacketPdf(result.vm);
    const filename = result.vm.claim.claimNumber.replace(/[^A-Za-z0-9._-]/g, "_");
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}.pdf"`,
        "Cache-Control": "no-store",
        "Content-Length": String(pdf.length),
      },
    });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.packet.GET");
  }
}
