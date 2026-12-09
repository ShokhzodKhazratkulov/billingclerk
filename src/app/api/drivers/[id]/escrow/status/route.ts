import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { setEscrowStatus } from "@/lib/escrow/write";
import { escrowStatusSchema } from "@/lib/escrow/validation";
import { ESCROW_WRITE_ROLES, escrowErrorResponse, escrowJsonBody, refusalResponse } from "@/lib/escrow/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH → Active (contributing) | Paused | Closed. A Closed plan still pays
 *  a requested release — that is the termination refund. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ESCROW_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await escrowJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(escrowStatusSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await setEscrowStatus(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "driver.escrow.status", entityType: "DriverEscrowAccount", entityId: write.account.id, changes: { before: write.before, after: parsed }, route: "PATCH /api/drivers/[id]/escrow/status", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ account: result.account });
  } catch (error) {
    return escrowErrorResponse(error, "api.drivers.escrow.status.PATCH", { orgId: org.orgId });
  }
}
