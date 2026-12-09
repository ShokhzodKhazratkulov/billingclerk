import "server-only";
/**
 * The ONE refusal→response and error→response classifier for the /fleet
 * workspace routes (FLT-9). Routes stay thin: requireRole → parse → one
 * read.ts/write.ts call inside withOrg → logAction → JSON, and every catch
 * block is `fleetErrorResponse`.
 *
 *   FleetAssetsDisabledError → 403 FLEET_ASSETS_DISABLED (the same code and
 *                              status POST /api/fleet returns — the org-level
 *                              feature gate, src/lib/trips/settings.ts)
 *   isUniqueViolation        → 409 (a 23505 the writer's SAVEPOINT did not classify)
 *   isFkViolation            → 409 subject-gone
 *   isDeadlockDetected       → 503 "Try again"
 *   anything else            → 500 + captureError
 *
 * A cross-org / missing id is a 404 byte-identical to a non-existent id
 * (C-6) — the writer's `not-found` refusal, mapped here.
 */
import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { Role } from "@/lib/require-role";
import { FleetAssetsDisabledError } from "@/lib/trips/settings";
import { isFleetUnitKind, type FleetUnitKind } from "./validation";
import type { FleetRefusal } from "./write";

/** GET: every office role; `driver` deliberately excluded (permissions.ts). */
export const FLEET_READ_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
/** PATCH fields: the POST /api/fleet posture. */
export const FLEET_WRITE_ROLES: Role[] = ["admin", "dispatcher"];
/** Archive / restore: admin only (owner bypasses requireRole). */
export const FLEET_RETIRE_ROLES: Role[] = ["admin"];

export function refusalResponse(refusal: FleetRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}

/** The URL segment is untrusted: anything but truck|trailer is a 404 that is
 *  byte-identical to an unknown id (never a 400 that confirms the shape). */
export function parseUnitKind(kind: string): FleetUnitKind | NextResponse {
  return isFleetUnitKind(kind) ? kind : NextResponse.json({ error: "not-found" }, { status: 404 });
}

export async function fleetJsonBody(request: NextRequest): Promise<unknown | NextResponse> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (text.trim() === "") return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
}

export function fleetErrorResponse(
  error: unknown,
  scope: string,
  extra: Record<string, unknown> = {}
): NextResponse {
  if (error instanceof FleetAssetsDisabledError) {
    return NextResponse.json({ error: error.message, code: "FLEET_ASSETS_DISABLED" }, { status: 403 });
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json({ error: "unit-number-conflict" }, { status: 409 });
  }
  if (isFkViolation(error)) {
    return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  }
  if (isDeadlockDetected(error)) {
    return NextResponse.json({ error: "Try again" }, { status: 503 });
  }
  captureError(error, { scope, extra });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
