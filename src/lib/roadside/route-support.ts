import "server-only";
/**
 * The ONE refusal→response and error→response classifier for the seven
 * roadside routes (ARCH-SPEC-tree2 §6; "no logic duplicated across files").
 * Routes stay thin: requireRole → parseOr400 → one write.ts/read.ts call
 * inside withOrg → logAction → JSON, and every catch block is this function.
 *
 *   isFkViolation      → 409 subject-gone      (a subject deleted mid-flight)
 *   isUniqueViolation  → 409 report-number-conflict (a 23505 the writer's
 *                        SAVEPOINT did not classify)
 *   isDeadlockDetected → 503 "Try again"       (F11's benign ABBA)
 *   isCheckViolation   → 409 stamp-invariant   (the DB refused a stamp/shape)
 *   MoneyError         → 500 + captureError    (§5.4 — the corrupt-column READ
 *                        path only; the client-reachable overflow is the
 *                        writer's 422 fine-total-overflow)
 *   anything else      → 500 + captureError
 *
 * A cross-org / missing id is a 404 byte-identical to a non-existent id
 * (C-6) — that is the writer's `not-found` refusal, mapped here.
 */
import { NextRequest, NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isCheckViolation, isDeadlockDetected, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { isRoadsideReportKey } from "./report-file";
import type { RoadsideRefusal } from "./write";

export function refusalResponse(refusal: RoadsideRefusal): NextResponse {
  return NextResponse.json({ error: refusal.code, ...refusal.detail }, { status: refusal.status });
}

/** Parse one JSON request without turning malformed bytes into a 500 or, for
 * the optional certification body, silently treating malformed JSON as `{}`.
 * An actually empty body may be allowed explicitly; truncated/non-JSON bytes
 * always receive the same typed 400 before any writer runs. */
export async function roadsideJsonBody(
  request: NextRequest,
  options: { allowEmpty?: boolean } = {}
): Promise<unknown | NextResponse> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (text.trim() === "") {
    return options.allowEmpty
      ? {}
      : NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
}

/** The object key is a server-side storage capability, never a client DTO.
 * Every roadside response exposes only whether a valid tenant-owned report is
 * attached. A corrupt/foreign stored pointer is alarmed and rendered absent;
 * the authenticated report route remains the sole key consumer. */
export function roadsideInspectionWire<
  T extends {
    id: string;
    reportFileKey: string | null;
    reportFilename: string | null;
  }
>(
  inspection: T,
  orgId: string
): Omit<T, "reportFileKey"> & { hasReport: boolean } {
  const { reportFileKey, ...safe } = inspection;
  const hasPointer = typeof reportFileKey === "string";
  const hasReport = hasPointer &&
    isRoadsideReportKey(reportFileKey, orgId);
  if (hasPointer && !hasReport) {
    captureError(new Error("roadside response suppressed an invalid report pointer"), {
      scope: "roadside.response.report_pointer.invalid",
      extra: { orgId, inspectionId: inspection.id },
    });
  }
  // A filename without an authorized pointer is not actionable evidence and
  // can be metadata copied from a corrupt foreign pointer. Keep the client
  // DTO internally consistent by rendering both facts absent.
  return {
    ...safe,
    reportFilename: hasReport ? safe.reportFilename : null,
    hasReport,
  };
}

export function roadsideErrorResponse(error: unknown, scope: string, extra?: Record<string, unknown>): NextResponse {
  if (isFkViolation(error)) {
    return NextResponse.json({ error: "subject-gone", message: "That driver, unit, trip or load no longer exists" }, { status: 409 });
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json({ error: "report-number-conflict", message: "This report number is already active — try again" }, { status: 409 });
  }
  if (isDeadlockDetected(error)) {
    return NextResponse.json({ error: "Try again" }, { status: 503 });
  }
  if (isCheckViolation(error)) {
    return NextResponse.json({ error: "stamp-invariant", message: "The database refused this change — reload and try again" }, { status: 409 });
  }
  captureError(error, { scope, extra });
  if (error instanceof MoneyError) {
    return NextResponse.json({ error: "Stored fine total is corrupt — contact support" }, { status: 500 });
  }
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}
