import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { assignFactor, FactorAssignmentError } from "@/lib/factoring/assign";
import {
  FACTOR_ASSIGN_ROLES,
  factorAssignSchema,
} from "@/lib/factoring/factor-vocabulary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assignmentFailure(error: unknown): NextResponse {
  if (error instanceof FactorAssignmentError) {
    return NextResponse.json(
      { error: error.message, reason: error.reason },
      {
        status: error.reason === "financials_not_found" || error.reason === "factor_not_found"
          ? 404
          : 409,
      },
    );
  }
  captureError(error, { scope: "api.factors.assign.POST" });
  return NextResponse.json({ error: "Factor assignment failed" }, { status: 500 });
}

export async function POST(request: NextRequest) {
  const org = await requireRole([...FACTOR_ASSIGN_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      factorAssignSchema,
      await request.json().catch(() => null),
    );
    if (parsed instanceof NextResponse) return parsed;
    const assignment = await withOrg(org.orgId, (tx) =>
      assignFactor(tx, org.orgId, parsed.financialsId, parsed.factorId, {
        actor: org,
        route: "POST /api/factors/assign",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }),
    );
    return NextResponse.json({ assignment });
  } catch (error) {
    return assignmentFailure(error);
  }
}
