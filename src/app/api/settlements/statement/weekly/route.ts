import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { captureError } from "@/lib/observe";
import { readWeeklyStatementDeliveries } from "@/lib/statement-weekly";
import { statementWeeklyQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const parsed = statementWeeklyQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Valid from/to dates are required" }, { status: 400 });
  try {
    const statements = await readWeeklyStatementDeliveries(org.orgId, parsed.data.from, parsed.data.to);
    if (!statements) return NextResponse.json({ error: "Invalid statement period" }, { status: 400 });
    return NextResponse.json({ statements });
  } catch (error) {
    captureError(error, { scope: "api.settlements.statement.weekly.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load weekly statements" }, { status: 500 });
  }
}
