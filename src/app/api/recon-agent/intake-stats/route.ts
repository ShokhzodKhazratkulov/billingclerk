/**
 * GET /api/recon-agent/intake-stats — R12's intake stats strip (/decisions/evidence).
 * ADMIN ONLY. Last-14-day (default) daily GmailReconIngestion counts — see
 * evidence-intake-stats.ts for the exact buckets and why every day (even a zero one)
 * is always emitted.
 *
 * Thin route: auth gate → lib call → return.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { parseOr400 } from "@/lib/validation";
import { INTAKE_STATS_DEFAULT_DAYS, getIntakeStats } from "@/lib/recon-agent/evidence-intake-stats";

export const runtime = "nodejs";

const intakeStatsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(60).default(INTAKE_STATS_DEFAULT_DAYS),
});

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  const params = new URL(request.url).searchParams;
  const query = parseOr400(intakeStatsQuerySchema, {
    ...Object.fromEntries([...params.entries()].filter(([, value]) => value !== "")),
  });
  if (query instanceof NextResponse) return query;

  try {
    const days = await getIntakeStats(org.orgId, query.days);
    return NextResponse.json({ days });
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.intake-stats.GET" });
    return NextResponse.json({ error: "Failed to fetch intake stats" }, { status: 500 });
  }
}
