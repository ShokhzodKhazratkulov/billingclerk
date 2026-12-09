import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { parseOr400, complianceExpiringQuerySchema } from "@/lib/validation";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { captureError } from "@/lib/observe";

export const dynamic = "force-dynamic";

/** GET fleet-wide expired and soon-expiring driver compliance documents. */
export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    const parsed = parseOr400(
      complianceExpiringQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (parsed instanceof NextResponse) return parsed;

    const result = await listExpiringDocuments(org.orgId, parsed);
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, {
      scope: "api.compliance.expiring.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to fetch expiring documents" },
      { status: 500 }
    );
  }
}
