import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { readPolicy } from "@/lib/insurance/read";
import { updatePolicy } from "@/lib/insurance/write";
import { policyUpdateSchema } from "@/lib/insurance/validation";
import { INSURANCE_READ_ROLES, INSURANCE_WRITE_ROLES, insuranceErrorResponse, insuranceJsonBody, refusalResponse } from "@/lib/insurance/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(INSURANCE_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const policy = await withOrg(org.orgId, (tx) => readPolicy(tx, org.orgId, id));
    if (!policy) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ policy });
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.id.GET", { orgId: org.orgId });
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(INSURANCE_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await insuranceJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(policyUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updatePolicy(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(org, {
        action: "insurance.policy.update", entityType: "InsurancePolicy", entityId: id, changes: { before: write.before, after: parsed },
        route: "PATCH /api/safety/insurance/[id]", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ policy: result.policy });
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.id.PATCH", { orgId: org.orgId });
  }
}
