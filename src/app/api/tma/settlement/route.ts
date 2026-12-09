/**
 * GET /api/tma/settlement — the driver's latest Finalized settlement statement,
 * read-only, for the Mini App (S2).
 *
 * Auth: requireTma. DRIVER-ONLY: a settlement belongs to exactly one driver, so
 * an OWNER self-testing (no driverId) has no statement of their own → 200
 * {statement:null, reason:"no_driver_profile"} (v1 keeps this simple — no
 * org-wide picker; the client shows an owner-preview empty state). A driver
 * gets their most-recent Finalized settlement, assembled via the SHARED
 * readStatementForSettlement so the Mini App, the web statement page, and the
 * emailed PDF can never disagree. The returned VM is already client-safe.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { readLatestDriverStatement } from "@/lib/latest-driver-statement";
import { requireTma } from "@/lib/require-tma";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    // Owner self-testing has no driver identity → no personal statement. Return a
    // 200 empty result (not a 404) so the client renders the owner-preview empty
    // state instead of a false "couldn't load" error banner (tmaJson throws on 404).
    if (!ctx.driverId) {
      return NextResponse.json({ statement: null, reason: "no_driver_profile" });
    }

    const latest = await readLatestDriverStatement(ctx.orgId, ctx.driverId);
    if (latest.status === "not_found") {
      return NextResponse.json({ statement: null });
    }

    // driverEmail is the auto-email recipient — not needed by the client here.
    return NextResponse.json({ statement: latest.statement });
  } catch (error) {
    captureError(error, { scope: "api.tma.settlement.GET", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to load your statement" }, { status: 500 });
  }
}
