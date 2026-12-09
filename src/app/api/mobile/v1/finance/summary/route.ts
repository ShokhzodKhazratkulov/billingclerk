import { NextResponse } from "next/server";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import {
  readMobileFinanceSummary,
  readMobileReceivables,
} from "@/lib/mobile/finance-server";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The office money window: summary totals plus the receivable rows they were
 * aggregated from, so the headline figures and the list can never disagree.
 *
 * `truncated` is passed through deliberately — when the row ceiling is hit the
 * totals describe a WINDOW, and the client must say so rather than present a
 * partial sum as the whole book (C-2).
 */
export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  if (!mobileCapabilitiesForRole(actor.role).includes("money.view")) {
    return NextResponse.json(
      { error: "You do not have access to org finances." },
      { status: 403 }
    );
  }

  try {
    const now = new Date();
    // One shared clock for both reads: measuring overdue twice could otherwise
    // straddle midnight and report a count that disagrees with the rows.
    const [summary, { receivables }] = await Promise.all([
      readMobileFinanceSummary(actor.orgId, now),
      readMobileReceivables(actor.orgId, now),
    ]);
    return NextResponse.json({ summary, receivables });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.finance.summary.GET",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load finance summary" },
      { status: 500 }
    );
  }
}
