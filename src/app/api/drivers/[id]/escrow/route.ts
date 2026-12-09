import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { escrowSummary } from "@/lib/escrow/read";
import { upsertEscrowAccount } from "@/lib/escrow/write";
import { escrowUpsertSchema } from "@/lib/escrow/validation";
import { ESCROW_READ_ROLES, ESCROW_WRITE_ROLES, escrowErrorResponse, escrowJsonBody, refusalResponse } from "@/lib/escrow/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET → the driver's escrow plan, the DERIVED balance and the ledger of
 *  settlement lines behind it. PUT → set up or edit the plan (admin/accountant). */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ESCROW_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const summary = await withOrg(org.orgId, (tx) => escrowSummary(tx, org.orgId, id));
    return NextResponse.json(summary);
  } catch (error) {
    return escrowErrorResponse(error, "api.drivers.escrow.GET", { orgId: org.orgId });
  }
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ESCROW_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await escrowJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(escrowUpsertSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await upsertEscrowAccount(tx, org.orgId, id, { email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "driver.escrow.upsert", entityType: "DriverEscrowAccount", entityId: write.account.id, changes: { before: write.before, after: parsed }, route: "PUT /api/drivers/[id]/escrow", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ account: result.account });
  } catch (error) {
    return escrowErrorResponse(error, "api.drivers.escrow.PUT", { orgId: org.orgId });
  }
}
