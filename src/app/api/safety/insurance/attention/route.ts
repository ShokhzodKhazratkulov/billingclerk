import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { insuranceAttention } from "@/lib/insurance/read";
import { INSURANCE_READ_ROLES, insuranceErrorResponse } from "@/lib/insurance/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/safety/insurance/attention — policies expired or expiring within
 *  the org's InsuranceCertificate lead days (the compliance Expiring tab). */
export async function GET() {
  const org = await requireRole(INSURANCE_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const result = await withOrg(org.orgId, (tx) => insuranceAttention(tx, org.orgId));
    return NextResponse.json(result);
  } catch (error) {
    return insuranceErrorResponse(error, "api.safety.insurance.attention.GET", { orgId: org.orgId });
  }
}
