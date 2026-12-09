import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  FACTOR_WRITE_ROLES,
  factorCreateSchema,
  factorUpdateSchema,
} from "@/lib/factoring/factor-vocabulary";
import {
  createFactor,
  FactorError,
  listFactors,
  updateFactor,
} from "@/lib/factoring/factors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function factorFailure(error: unknown, scope: string): NextResponse {
  if (error instanceof FactorError) {
    return NextResponse.json(
      { error: error.message, reason: error.reason },
      { status: error.reason === "not_found" ? 404 : 409 },
    );
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json(
      { error: "An active factor with this name already exists." },
      { status: 409 },
    );
  }
  if (isCheckViolation(error)) {
    return NextResponse.json({ error: "Factor data is outside the allowed bounds." }, { status: 400 });
  }
  captureError(error, { scope });
  return NextResponse.json({ error: "Factor request failed" }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const includeArchived = new URL(request.url).searchParams.get("archived") === "1";
    const factors = await withOrg(org.orgId, (tx) =>
      listFactors(tx, org.orgId, includeArchived),
    );
    return NextResponse.json({ factors });
  } catch (error) {
    return factorFailure(error, "api.factors.GET");
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole([...FACTOR_WRITE_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      factorCreateSchema,
      await request.json().catch(() => null),
    );
    if (parsed instanceof NextResponse) return parsed;
    const factor = await withOrg(org.orgId, (tx) =>
      createFactor(tx, org.orgId, parsed, {
        actor: org,
        route: "POST /api/factors",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }),
    );
    return NextResponse.json({ factor }, { status: 201 });
  } catch (error) {
    return factorFailure(error, "api.factors.POST");
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole([...FACTOR_WRITE_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      factorUpdateSchema,
      await request.json().catch(() => null),
    );
    if (parsed instanceof NextResponse) return parsed;
    const factor = await withOrg(org.orgId, (tx) =>
      updateFactor(tx, org.orgId, parsed, {
        actor: org,
        route: "PATCH /api/factors",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }),
    );
    return NextResponse.json({ factor });
  } catch (error) {
    return factorFailure(error, "api.factors.PATCH");
  }
}
