import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { addClaimCost, voidClaimCost } from "@/lib/claims/claim-costs";
import { refusalResponse } from "@/lib/claims/claim-refusal";
import { CLAIM_WRITE_ROLES, actorFrom, claimErrorResponse } from "@/lib/claims/claim-route-support";
import { claimCostCreateSchema, claimCostVoidSchema, dayOrNull, requiredCents } from "@/lib/claims/claim-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/claims/[id]/costs — one ledger row (magnitude + direction). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimCostCreateSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, (tx) =>
      addClaimCost(
        tx,
        org.orgId,
        id,
        parsed.expectedVersion,
        {
          category: parsed.category,
          direction: parsed.direction,
          amountCents: requiredCents(parsed.amountCents, "amountCents"),
          description: parsed.description,
          vendor: parsed.vendor ?? null,
          incurredOn: dayOrNull(parsed.incurredOn),
        },
        actorFrom(org, request, "POST /api/claims/[id]/costs")
      )
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ cost: result.cost, claim: { version: result.version } }, { status: 201 });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.costs.POST");
  }
}

/** PATCH /api/claims/[id]/costs {action:"void", costId, reason} — tombstone, never edit/delete. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimCostVoidSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const result = await withOrg(org.orgId, (tx) =>
      voidClaimCost(tx, org.orgId, id, parsed.expectedVersion, parsed.costId, parsed.reason, actorFrom(org, request, "PATCH /api/claims/[id]/costs"))
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ cost: result.cost, claim: { version: result.version } });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.costs.PATCH");
  }
}
