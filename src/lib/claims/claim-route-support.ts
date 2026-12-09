import "server-only";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { OrgSession } from "@/lib/require-auth";
import type { Role } from "@/lib/role-types";
import { CLAIM_ADJUDICATED_STATUSES } from "./claim-kinds";
import type { ClaimActor } from "./claim";

/**
 * The bits every claim route shares (spec §5.8/§6), declared once so the six
 * route files stay thin (ENGINEERING_STANDARDS "thin routes") and the role
 * matrix has ONE home the route tests pin.
 *
 *   list / detail / packet               admin · dispatcher · accountant · readonly
 *   create · fields · link · cost · Submitted/Open   admin · dispatcher
 *   Approved / Denied / Closed / Voided  admin · accountant  (adjudication is money)
 *   driver                               403 everywhere (C-40)
 * `owner` bypasses inside requireRole itself.
 */
export const CLAIM_LIST_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
export const CLAIM_WRITE_ROLES: Role[] = ["admin", "dispatcher"];
export const CLAIM_ADJUDICATE_ROLES: Role[] = ["admin", "accountant"];

/** Which roles may PATCH a transition to `to` (owner always). Voided rides
 *  with the adjudication roles: voiding a claim is the correction path for a
 *  money artefact, not a dispatcher edit. */
export function rolesForTransition(to: string): Role[] {
  return CLAIM_ADJUDICATED_STATUSES.has(to) || to === "Voided" ? CLAIM_ADJUDICATE_ROLES : CLAIM_WRITE_ROLES;
}

/** Second, body-dependent gate for PATCH /api/claims/[id] (C-2: computed
 *  server-side from the BODY's `to`, after the coarse requireRole). */
export function transitionForbidden(session: OrgSession, to: string): NextResponse | null {
  if (session.role === "owner") return null;
  const need = rolesForTransition(to);
  if (need.includes(session.role as Role)) return null;
  return NextResponse.json({ error: "Forbidden", need, have: session.role }, { status: 403 });
}

export function actorFrom(
  session: OrgSession,
  request: { headers: { get(name: string): string | null } },
  route: string
): ClaimActor {
  return {
    session,
    route,
    ip: clientIp(request),
    userAgent: request.headers.get("user-agent") ?? undefined,
  };
}

/** The classification every claim route's catch runs (spec §6): MoneyError →
 *  400, unique → 409, FK → 409, CHECK → 422, deadlock → 503, else captured 500. */
export function claimErrorResponse(error: unknown, scope: string): NextResponse {
  if (error instanceof MoneyError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json({ error: "This claim is being updated elsewhere — reload and try again" }, { status: 409 });
  }
  if (isFkViolation(error)) {
    return NextResponse.json({ error: "A referenced load, vehicle, inspection or contact no longer exists" }, { status: 409 });
  }
  if (isCheckViolation(error)) {
    return NextResponse.json({ error: "constraint-violated", message: "The claim would violate a database rule — reload and try again" }, { status: 422 });
  }
  if (isDeadlockDetected(error)) {
    return NextResponse.json({ error: "Try again" }, { status: 503 });
  }
  captureError(error, { scope });
  return NextResponse.json({ error: "Failed to process claim request" }, { status: 500 });
}
