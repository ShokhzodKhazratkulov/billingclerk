import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { createClaim } from "@/lib/claims/claim";
import { listClaims } from "@/lib/claims/claim-read";
import { refusalResponse } from "@/lib/claims/claim-refusal";
import {
  CLAIM_LIST_ROLES,
  CLAIM_WRITE_ROLES,
  actorFrom,
  claimErrorResponse,
} from "@/lib/claims/claim-route-support";
import {
  claimCreateSchema,
  claimsQuerySchema,
  dayOrNull,
  optionalCents,
  requiredCents,
} from "@/lib/claims/claim-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/claims — cursor list; `loadSummary` rides along with ?loadId= (§5.7). */
export async function GET(request: NextRequest) {
  const org = await requireRole(CLAIM_LIST_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimsQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, (tx) => listClaims(tx, org.orgId, parsed));
    if (result.status === "invalid_cursor") return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
    return NextResponse.json(result.page);
  } catch (error) {
    return claimErrorResponse(error, "api.claims.GET");
  }
}

/** POST /api/claims — 201 `{ claim }`, or 200 `{ claim, replayed: true }` on a requestId replay. */
export async function POST(request: NextRequest) {
  const org = await requireRole(CLAIM_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimCreateSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    // Money crosses the wire as dollarish and is converted ONCE here (§5.9).
    const input = {
      requestId: parsed.requestId,
      claimType: parsed.claimType,
      loadId: parsed.loadId ?? null,
      accidentId: parsed.accidentId ?? null,
      inspectionId: parsed.inspectionId ?? null,
      vehicleId: parsed.vehicleId ?? null,
      customerId: parsed.customerId ?? null,
      incidentDate: dayOrNull(parsed.incidentDate),
      reportedDate: dayOrNull(parsed.reportedDate),
      description: parsed.description ?? null,
      claimedAmountCents: requiredCents(parsed.claimedAmountCents, "claimedAmountCents"),
      reserveAmountCents: optionalCents(parsed.reserveAmountCents),
      deductibleCents: optionalCents(parsed.deductibleCents),
      insurerName: parsed.insurerName ?? null,
      policyNumber: parsed.policyNumber ?? null,
      insurerClaimNumber: parsed.insurerClaimNumber ?? null,
      adjusterName: parsed.adjusterName ?? null,
      adjusterPhone: parsed.adjusterPhone ?? null,
      adjusterEmail: parsed.adjusterEmail ?? null,
    };
    const result = await withOrg(org.orgId, (tx) =>
      createClaim(tx, org.orgId, input, actorFrom(org, request, "POST /api/claims"))
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json(
      { claim: result.claim, replayed: result.replayed },
      { status: result.replayed ? 200 : 201 }
    );
  } catch (error) {
    return claimErrorResponse(error, "api.claims.POST");
  }
}
