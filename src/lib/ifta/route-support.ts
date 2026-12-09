import "server-only";
import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";

export { fleetJsonBody as iftaJsonBody } from "@/lib/fleet/route-support";
export { IFTA_READ_ROLES, IFTA_WRITE_ROLES } from "./permissions";

export function iftaErrorResponse(error: unknown, scope: string, extra: Record<string, unknown> = {}): NextResponse {
  if (isFkViolation(error)) return NextResponse.json({ error: "subject-gone" }, { status: 409 });
  if (isUniqueViolation(error)) return NextResponse.json({ error: "duplicate" }, { status: 409 });
  if (isCheckViolation(error)) return NextResponse.json({ error: "invariant" }, { status: 409 });
  captureError(error, { scope, extra });
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
