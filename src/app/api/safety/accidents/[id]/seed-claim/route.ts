import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { seedCargoClaims } from "@/lib/accidents/seed-cargo-claim";
import { seedClaimSchema } from "@/lib/accidents/validation";
import {
  ACCIDENT_WRITE_ROLES,
  accidentActorFrom,
  accidentErrorResponse,
} from "../../route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Seed one CargoDamage claim per eligible signed VIN inspection. The core
 * writer owns idempotency, lock order and the all-or-nothing savepoint. */
export async function POST(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ACCIDENT_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      seedClaimSchema,
      await request.json().catch(() => null)
    );
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, (tx) =>
      seedCargoClaims(
        tx,
        org.orgId,
        id,
        parsed.expectedVersion,
        accidentActorFrom(
          org,
          request,
          "POST /api/safety/accidents/[id]/seed-claim"
        )
      )
    );
    if (!result.ok) {
      return NextResponse.json(
        { error: result.refusal.code, ...result.refusal.detail },
        { status: result.refusal.status }
      );
    }
    return NextResponse.json({
      created: result.created,
      existing: result.existing,
      skipped: result.skipped,
      accident: result.accident,
    });
  } catch (error) {
    return accidentErrorResponse(
      error,
      "api.safety.accidents.seed-claim.POST",
      { orgId: org.orgId }
    );
  }
}
