import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { escrowBalance } from "@/lib/escrow/read";
import { cancelRelease, requestRelease } from "@/lib/escrow/write";
import { escrowReleaseSchema } from "@/lib/escrow/validation";
import { ESCROW_WRITE_ROLES, escrowErrorResponse, escrowJsonBody, refusalResponse } from "@/lib/escrow/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST → request a refund of up to the balance; the next settlement draft
 *  pays it as an escrow-release line. DELETE → withdraw the request. */
export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ESCROW_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await escrowJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(escrowReleaseSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const { balanceCents } = await escrowBalance(tx, org.orgId, id);
      const write = await requestRelease(tx, org.orgId, id, parsed, balanceCents);
      if (!write.ok) return write;
      await logAction(org, { action: "driver.escrow.releaseRequest", entityType: "DriverEscrowAccount", entityId: write.account.id, changes: { after: { ...parsed, balanceCents } }, route: "POST /api/drivers/[id]/escrow/release", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ account: result.account });
  } catch (error) {
    return escrowErrorResponse(error, "api.drivers.escrow.release.POST", { orgId: org.orgId });
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ESCROW_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await cancelRelease(tx, org.orgId, id);
      if (!write.ok) return write;
      await logAction(org, { action: "driver.escrow.releaseCancel", entityType: "DriverEscrowAccount", entityId: write.account.id, changes: { before: write.before }, route: "DELETE /api/drivers/[id]/escrow/release", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ account: result.account });
  } catch (error) {
    return escrowErrorResponse(error, "api.drivers.escrow.release.DELETE", { orgId: org.orgId });
  }
}
