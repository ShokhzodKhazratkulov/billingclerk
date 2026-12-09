import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { updateMembership } from "@/lib/drug-alcohol/write";
import { daMembershipUpdateSchema } from "@/lib/drug-alcohol/validation";
import { DA_ROLES, auditContext, daErrorResponse, daJsonBody, refusalResponse } from "@/lib/drug-alcohol/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH one membership: rename the consortium, fix the enrolment date, or
 *  REMOVE the driver from the pool (removedOn + reason). Admin only. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await daJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(daMembershipUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updateMembership(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: parsed.removedOn ? "drugAlcohol.pool.remove" : "drugAlcohol.pool.update", entityType: "DrugAlcoholPoolMembership", entityId: id, changes: { before: write.before, after: parsed }, route: "PATCH /api/safety/drug-alcohol/pool/[id]", ...auditContext(request) }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ membership: result.membership });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.pool.PATCH", { orgId: org.orgId });
  }
}
