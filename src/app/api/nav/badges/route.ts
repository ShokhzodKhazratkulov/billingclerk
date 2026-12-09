import { NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { getNavBadgeCounts } from "@/lib/nav/badges-service";
import { captureError } from "@/lib/observe";

export const dynamic = "force-dynamic";

/**
 * GET /api/nav/badges
 *
 * Ultra-fast aggregate endpoint for top-level navigation badges (unassigned loads & overdue invoices).
 * Replaces the 8.52 MB loads payload previously fetched on every route change by useNavBadges().
 */
export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    const counts = await getNavBadgeCounts(org.orgId);
    return NextResponse.json(counts, {
      headers: {
        "Cache-Control": "private, no-cache, must-revalidate",
      },
    });
  } catch (error) {
    captureError(error, {
      scope: "api.nav.badges.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to fetch badge counts" },
      { status: 500 }
    );
  }
}
