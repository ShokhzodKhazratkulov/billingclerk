import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { transitionClaim, updateClaimFields, type ClaimFieldPatch } from "@/lib/claims/claim";
import { readClaimWithEvidence } from "@/lib/claims/claim-read";
import { refusalResponse } from "@/lib/claims/claim-refusal";
import {
  CLAIM_ADJUDICATE_ROLES,
  CLAIM_LIST_ROLES,
  CLAIM_WRITE_ROLES,
  actorFrom,
  claimErrorResponse,
  transitionForbidden,
} from "@/lib/claims/claim-route-support";
import { claimPatchSchema, dayOrNull, optionalCents } from "@/lib/claims/claim-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/claims/[id] — claim + links + costs + evidence VM (ids/booleans only) + net. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole(CLAIM_LIST_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const result = await readClaimWithEvidence(org.orgId, id);
    if (!result) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    return claimErrorResponse(error, "api.claims.id.GET");
  }
}

/** PATCH /api/claims/[id] — `{action:"update"}` (fields) or `{action:"transition"}`.
 *  Two server-side gates (C-2): the coarse requireRole, then the BODY-dependent
 *  role for a transition target (a dispatcher may Submit, never Approve). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole([...CLAIM_WRITE_ROLES, ...CLAIM_ADJUDICATE_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(claimPatchSchema, await request.json().catch(() => null));
    if (parsed instanceof NextResponse) return parsed;
    const { id } = await params;
    const actor = actorFrom(org, request, "PATCH /api/claims/[id]");

    if (parsed.action === "transition") {
      const forbidden = transitionForbidden(org, parsed.to);
      if (forbidden) return forbidden;
      const approvedAmountCents = optionalCents(parsed.approvedAmountCents);
      const result = await withOrg(org.orgId, (tx) =>
        transitionClaim(tx, org.orgId, id, parsed.expectedVersion, parsed.to, { approvedAmountCents, reason: parsed.reason ?? null }, actor)
      );
      if (!result.ok) return refusalResponse(result.refusal);
      return NextResponse.json({ claim: result.claim });
    }

    // Field edit — a dispatcher/admin path (accountants adjudicate, they do not re-key).
    const editForbidden = transitionForbidden(org, "Open");
    if (editForbidden) return editForbidden;
    const patch: ClaimFieldPatch = {};
    if (parsed.accidentId !== undefined) patch.accidentId = parsed.accidentId;
    if (parsed.description !== undefined) patch.description = parsed.description;
    if (parsed.incidentDate !== undefined) patch.incidentDate = dayOrNull(parsed.incidentDate);
    if (parsed.reportedDate !== undefined && parsed.reportedDate !== null && parsed.reportedDate !== "") {
      patch.reportedDate = dayOrNull(parsed.reportedDate) ?? undefined;
    }
    if (parsed.claimedAmountCents !== undefined && parsed.claimedAmountCents !== null && parsed.claimedAmountCents !== "") {
      patch.claimedAmountCents = optionalCents(parsed.claimedAmountCents) ?? undefined;
    }
    if (parsed.reserveAmountCents !== undefined) patch.reserveAmountCents = optionalCents(parsed.reserveAmountCents);
    if (parsed.deductibleCents !== undefined) patch.deductibleCents = optionalCents(parsed.deductibleCents);
    if (parsed.customerId !== undefined) patch.customerId = parsed.customerId;
    for (const key of ["insurerName", "policyNumber", "insurerClaimNumber", "adjusterName", "adjusterPhone", "adjusterEmail"] as const) {
      if (parsed[key] !== undefined) patch[key] = parsed[key];
    }
    const result = await withOrg(org.orgId, (tx) =>
      updateClaimFields(tx, org.orgId, id, parsed.expectedVersion, patch, actor)
    );
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ claim: result.claim });
  } catch (error) {
    return claimErrorResponse(error, "api.claims.id.PATCH");
  }
}
