import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { FactorAssignmentError, releaseFactor } from "@/lib/factoring/assign";
import {
  FACTOR_ASSIGN_ROLES,
  factorReleaseSchema,
} from "@/lib/factoring/factor-vocabulary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const org = await requireRole([...FACTOR_ASSIGN_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      factorReleaseSchema,
      await request.json().catch(() => null),
    );
    if (parsed instanceof NextResponse) return parsed;
    const assignment = await withOrg(org.orgId, (tx) =>
      releaseFactor(tx, org.orgId, parsed.financialsId, {
        actor: org,
        route: "POST /api/factors/release",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }),
    );
    return NextResponse.json({ assignment });
  } catch (error) {
    if (error instanceof FactorAssignmentError) {
      return NextResponse.json(
        { error: error.message, reason: error.reason },
        { status: 404 },
      );
    }
    captureError(error, { scope: "api.factors.release.POST" });
    return NextResponse.json({ error: "Factor release failed" }, { status: 500 });
  }
}
