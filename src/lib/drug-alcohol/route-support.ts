import "server-only";
/**
 * Shared route plumbing for the drug & alcohol register (SAF-7): the ONE
 * role list (admin — medical-adjacent PII; owner bypasses in requireRole),
 * the refusal→response map, the error classifier, and `auditRead` — every
 * GET writes an audit row saying WHO read WHAT (plan §4 SAF-7: reads are
 * audited, not only writes).
 */
import { NextRequest, NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { Role } from "@/lib/require-role";
import type { OrgSession } from "@/lib/require-auth";
import type { Prisma } from "@prisma/client";
import type { DaRefusal } from "./write";

export { fleetJsonBody as daJsonBody } from "@/lib/fleet/route-support";

export const DA_ROLES: Role[] = ["admin"];

export function refusalResponse(refusal: DaRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}
export function daErrorResponse(error: unknown, scope: string, extra: Record<string, unknown> = {}): NextResponse {
  if (isFkViolation(error)) return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  if (isUniqueViolation(error)) return NextResponse.json({ error: "already-enrolled" }, { status: 409 });
  if (isCheckViolation(error)) return NextResponse.json({ error: "invariant" }, { status: 409 });
  if (isDeadlockDetected(error)) return NextResponse.json({ error: "Try again" }, { status: 503 });
  captureError(error, { scope, extra });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}

/** The read-audit row: scope + the filter that was applied, never the rows. */
export async function auditRead(tx: Prisma.TransactionClient, org: OrgSession, request: NextRequest, scope: string, detail: Record<string, unknown>): Promise<void> {
  await logAction(
    org,
    { action: `drugAlcohol.${scope}.read`, entityType: "DrugAlcoholRegister", entityId: org.orgId, changes: detail, route: `GET ${new URL(request.url).pathname}`, ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined },
    tx
  );
}
export function auditContext(request: NextRequest) {
  return { ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined };
}
