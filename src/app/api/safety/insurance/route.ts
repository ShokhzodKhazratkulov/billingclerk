import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listPolicies } from "@/lib/insurance/read";
import { createPolicy } from "@/lib/insurance/write";
import { policyCreateSchema, policyListQuerySchema } from "@/lib/insurance/validation";
import { INSURANCE_READ_ROLES, INSURANCE_WRITE_ROLES, insuranceErrorResponse, insuranceJsonBody, refusalResponse } from "@/lib/insurance/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The insurance policy register (SAF-3). GET office roles; POST admin/accountant.
 *  Every money field is integer cents; a dollar string is a 400 (C-5). */
export async function GET(request: NextRequest) {
  const org = await requireRole(INSURANCE_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(policyListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const result = await withOrg(org.orgId, (tx) => listPolicies(tx, org.orgId, query));
    return NextResponse.json(result);
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.GET", { orgId: org.orgId });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(INSURANCE_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await insuranceJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(policyCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await createPolicy(tx, org.orgId, { email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(org, {
        action: "insurance.policy.create", entityType: "InsurancePolicy", entityId: write.policy.id,
        changes: { after: { coverageKind: parsed.coverageKind, insurerName: parsed.insurerName, policyNumber: parsed.policyNumber, limitCents: parsed.limitCents, premiumCents: parsed.premiumCents, effectiveOn: parsed.effectiveOn, expiresOn: parsed.expiresOn } },
        route: "POST /api/safety/insurance", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ policy: result.policy }, { status: 201 });
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.POST", { orgId: org.orgId });
  }
}
