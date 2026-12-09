import "server-only";
import { NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { Role } from "@/lib/require-role";
import type { FuelRefusal } from "./write";

export { fleetJsonBody as fuelJsonBody } from "@/lib/fleet/route-support";

/** Fuel is an accounting surface as much as a fleet one: accountants write. */
export const FUEL_READ_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
export const FUEL_WRITE_ROLES: Role[] = ["admin", "dispatcher", "accountant"];
export const FUEL_VOID_ROLES: Role[] = ["admin", "accountant"];

export function refusalResponse(refusal: FuelRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}
export function fuelErrorResponse(error: unknown, scope: string, extra: Record<string, unknown> = {}): NextResponse {
  if (isFkViolation(error)) return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  if (isUniqueViolation(error)) return NextResponse.json({ error: "duplicate" }, { status: 409 });
  if (isCheckViolation(error)) return NextResponse.json({ error: "invariant" }, { status: 409 });
  if (isDeadlockDetected(error)) return NextResponse.json({ error: "Try again" }, { status: 503 });
  captureError(error, { scope, extra: { ...extra, money: error instanceof MoneyError } });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
