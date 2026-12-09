import "server-only";
/**
 * The ONE refusal→response and error→response classifier for the work-order
 * routes (FLT-2′). Routes stay thin: requireRole → parse → one write.ts/
 * read.ts call inside withOrg → logAction → JSON; every catch is
 * `workOrderErrorResponse`. Same map as fleet/route-support.ts (the same
 * org-level fleet-assets switch gates every write here).
 */
import { NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { Role } from "@/lib/require-role";
import { FleetAssetsDisabledError } from "@/lib/trips/settings";
import type { WorkOrderRefusal } from "./write";

export { fleetJsonBody as workOrderJsonBody } from "@/lib/fleet/route-support";

export const WORK_ORDER_READ_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
export const WORK_ORDER_WRITE_ROLES: Role[] = ["admin", "dispatcher"];
/** void + reopen — admin only (owner bypasses). */
export const WORK_ORDER_ADMIN_ROLES: Role[] = ["admin"];

export function refusalResponse(refusal: WorkOrderRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}

export function workOrderErrorResponse(error: unknown, scope: string, extra: Record<string, unknown> = {}): NextResponse {
  if (error instanceof FleetAssetsDisabledError) {
    return NextResponse.json({ error: error.message, code: "FLEET_ASSETS_DISABLED" }, { status: 403 });
  }
  if (isFkViolation(error)) return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  if (isUniqueViolation(error)) return NextResponse.json({ error: "number-conflict" }, { status: 409 });
  if (isCheckViolation(error)) return NextResponse.json({ error: "invariant" }, { status: 409 });
  if (isDeadlockDetected(error)) return NextResponse.json({ error: "Try again" }, { status: 503 });
  // The corrupt-column READ path only — the client-reachable overflow is the
  // writer's typed 422 total-overflow.
  captureError(error, { scope, extra: { ...extra, money: error instanceof MoneyError } });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
