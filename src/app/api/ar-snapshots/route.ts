/**
 * GET /api/ar-snapshots — the org's point-in-time AR aging history (Phase C).
 * Returns every ArSnapshot row for the tenant, newest closing month first. The
 * rows are written by the daily billing cron's monthly capture
 * (captureAndPersistArSnapshot) using the SAME arAging() the dashboard shows, so
 * this is the historical companion to the live AR aging bar.
 *
 * Auth: admin/accountant (owner bypasses) — the SAME gate as the billing/reports
 * surfaces (POST /api/reports/run, GET /api/qbo/expenses). A lower-privileged
 * member can't curl the org's AR aging history.
 *
 * Money stays integer CENTS on the wire; dates are ISO strings. The client
 * formats at the edge (formatUSD / date rendering). No params in v1.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { collectedCentsByMonth, paidMonthKey, type PaidRowLike } from "@/lib/ar-collected";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  try {
    const { rows, collected } = await withOrg(org.orgId, async (tx) => {
      const rows = await tx.arSnapshot.findMany({
        where: { orgId: org.orgId },
        orderBy: { monthKey: "desc" },
      });
      if (rows.length === 0) return { rows, collected: {} as Record<string, number> };

      // Collected-$ (P5 #24) is computed LIVE per snapshot month, not stored on
      // the snapshot (zero migrations; a late-recorded payment self-corrects on
      // the next read instead of freezing wrong). Bound the scan to paidDate >=
      // the oldest snapshot month — Prisma `gte` on the nullable column also
      // excludes NULLs (un-paid rows) by SQL comparison semantics. COD/Cancelled
      // exclusion happens in collectedCentsByMonth (JS, C-1-safe), mirroring the
      // snapshot writer's AR-book owner rules.
      // Explicit min (gatekeep F8) — never trust result ordering for a bound
      // that silently zeroes older months' Collected if it flips.
      const oldestMonth = rows.reduce((min, r) => (r.monthKey < min ? r.monthKey : min), rows[0].monthKey);
      const paid = await tx.financials.findMany({
        where: { orgId: org.orgId, paidDate: { gte: oldestMonth } },
        select: {
          paidDate: true,
          paidAmountCents: true,
          grossRate: true,
          invoiceAccessorialCents: true,
          load: { select: { status: true, paymentMethod: true } },
        },
      });
      return { rows, collected: collectedCentsByMonth(paid as PaidRowLike[]) };
    });
    // ISO the two Date fields; integer cents pass through raw (client formats).
    return NextResponse.json(
      rows.map((r) => ({
        id: r.id,
        monthKey: r.monthKey.toISOString(),
        asOf: r.asOf.toISOString(),
        currentCents: r.currentCents,
        d31_60Cents: r.d31_60Cents,
        d61_90Cents: r.d61_90Cents,
        d90plusCents: r.d90plusCents,
        overdueCents: r.overdueCents,
        totalCents: r.totalCents,
        openInvoiceCount: r.openInvoiceCount,
        // Cash received during the month (paidDate month, UTC) — see ar-collected.ts.
        collectedCents: collected[paidMonthKey(r.monthKey)] ?? 0,
        createdAt: r.createdAt.toISOString(),
      }))
    );
  } catch (error) {
    captureError(error, { scope: "api.arSnapshots.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to fetch AR snapshots" }, { status: 500 });
  }
}
