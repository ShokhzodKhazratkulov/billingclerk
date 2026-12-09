import "server-only";
import { NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { Role } from "@/lib/require-role";
import type { InsuranceRefusal } from "./write";

export { fleetJsonBody as insuranceJsonBody } from "@/lib/fleet/route-support";

/** Office roles read; the people who pay the premium write. */
export const INSURANCE_READ_ROLES: Role[] = ["admin", "dispatcher", "accountant", "readonly"];
export const INSURANCE_WRITE_ROLES: Role[] = ["admin", "accountant"];

export function refusalResponse(refusal: InsuranceRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}
export function insuranceErrorResponse(error: unknown, scope: string, extra: Record<string, unknown> = {}): NextResponse {
  if (isFkViolation(error)) return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  if (isUniqueViolation(error)) return NextResponse.json({ error: "duplicate" }, { status: 409 });
  if (isCheckViolation(error)) return NextResponse.json({ error: "invariant" }, { status: 409 });
  if (isDeadlockDetected(error)) return NextResponse.json({ error: "Try again" }, { status: 503 });
  captureError(error, { scope, extra: { ...extra, money: error instanceof MoneyError } });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
