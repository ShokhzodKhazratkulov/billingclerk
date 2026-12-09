import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { cancelPolicy } from "@/lib/insurance/write";
import { policyCancelSchema } from "@/lib/insurance/validation";
import { INSURANCE_WRITE_ROLES, insuranceErrorResponse, insuranceJsonBody, refusalResponse } from "@/lib/insurance/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/safety/insurance/[id]/cancel — stamps cancelledOn + reason; the
 *  policy stays as history and is frozen from here on. Admin/accountant. */
export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(INSURANCE_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await insuranceJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(policyCancelSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await cancelPolicy(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(org, {
        action: "insurance.policy.cancel", entityType: "InsurancePolicy", entityId: id, changes: { before: write.before, after: parsed },
        route: "POST /api/safety/insurance/[id]/cancel", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ policy: result.policy });
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.cancel.POST", { orgId: org.orgId });
  }
}
