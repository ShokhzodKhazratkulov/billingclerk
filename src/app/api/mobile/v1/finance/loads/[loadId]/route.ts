import { NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { readMobileLoadFinance } from "@/lib/mobile/finance-server";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per-load money detail. `money.view` reads; `canMarkPaid` in the payload is
 *  decided from the actor's `money.manage`, and the mutation route re-checks it
 *  regardless (C-2). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ loadId: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  const capabilities = mobileCapabilitiesForRole(actor.role);
  if (!capabilities.includes("money.view")) {
    return NextResponse.json(
      { error: "You do not have access to org finances." },
      { status: 403 }
    );
  }

  const { loadId } = await params;

  try {
    const result = await readMobileLoadFinance(actor.orgId, loadId, {
      canManageMoney: capabilities.includes("money.manage"),
    });
    if (result.status === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    return NextResponse.json({ finance: result.finance });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.finance.load.GET",
      extra: { orgId: actor.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to load finance detail" },
      { status: 500 }
    );
  }
}
