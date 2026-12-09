import "server-only";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import {
  isCheckViolation,
  isDeadlockDetected,
  isFkViolation,
  isUniqueViolation,
} from "@/lib/prisma-errors";
import type { OrgSession } from "@/lib/require-auth";
import type { Role } from "@/lib/role-types";

export const ACCIDENT_VIEW_ROLES: Role[] = [
  "admin",
  "dispatcher",
  "accountant",
  "readonly",
];
export const ACCIDENT_WRITE_ROLES: Role[] = ["admin", "dispatcher"];
export const ACCIDENT_EXPORT_ROLES: Role[] = ["admin", "accountant"];

export function accidentActorFrom(
  session: OrgSession,
  request: { headers: { get(name: string): string | null } },
  route: string
) {
  return {
    session,
    route,
    ip: clientIp(request),
    userAgent: request.headers.get("user-agent") ?? undefined,
  };
}

export function accidentErrorResponse(
  error: unknown,
  scope: string,
  extra?: Record<string, unknown>,
  options?: { catalogCheck?: boolean }
): NextResponse {
  if (isFkViolation(error)) {
    return NextResponse.json(
      {
        error: "subject-gone",
        message: "A referenced driver, unit, trip, load or evidence row no longer exists",
      },
      { status: 409 }
    );
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json(
      { error: "register-collision", message: "The accident register changed — reload and try again" },
      { status: 409 }
    );
  }
  if (isDeadlockDetected(error)) {
    return NextResponse.json({ error: "Try again" }, { status: 503 });
  }
  if (isCheckViolation(error)) {
    return NextResponse.json(
      options?.catalogCheck
        ? {
            error: "catalog-changed",
            message: "The document catalog changed — reload and try again",
          }
        : {
            error: "constraint-violated",
            message: "The accident would violate a database rule — reload and try again",
          },
      { status: 422 }
    );
  }
  captureError(error, { scope, ...(extra ? { extra } : {}) });
  return NextResponse.json({ error: "Failed to process accident request" }, { status: 500 });
}
