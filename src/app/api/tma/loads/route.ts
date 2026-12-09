/**
 * GET /api/tma/loads — the driver's active loads for the Mini App list (S2).
 *
 * Auth: requireTma (initData → TelegramUser). A DRIVER sees only their own loads
 * (orgId + driverId); an OWNER self-testing sees the whole org's loads (driverId
 * filter dropped, orgId kept — never cross-org). "Active" = Pending/InTransit
 * plus recently-Delivered (last 7d) for reference. Lean select for a mobile card;
 * per-load inspection phase state is joined from the load's ACTIVE (non-Voided)
 * LoadInspection so the card can show pickup/delivery chips.
 *
 * All tenant reads run inside withOrg(ctx.orgId) with explicit orgId filters
 * (defense-in-depth + RLS floor). Ordering: InTransit first, then Pending by
 * pickupDate asc, then Delivered — computed after the read (Prisma can't express
 * this status precedence in one orderBy).
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireTma } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Recently-delivered reference window (ms). */
const DELIVERED_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Status precedence for the list order (lower = earlier). */
const STATUS_ORDER: Record<string, number> = { InTransit: 0, Pending: 1, Delivered: 2 };

export async function GET(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const now = new Date();
    const deliveredSince = new Date(now.getTime() - DELIVERED_LOOKBACK_MS);

    // Active + recently-delivered. driverId filter only for a driver (owner sees
    // all of THEIR org). orgId is always present — never cross-tenant.
    const where: Prisma.LoadWhereInput = {
      orgId: ctx.orgId,
      ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
      // The legacy Mini App executes individual Loads. Active Trip members are
      // executed from the Trip workflow and must never appear here as a second
      // independent job with stale per-load pay.
      tripLoads: { none: { removedAt: null } },
      OR: [
        { status: { in: ["Pending", "InTransit"] } },
        { status: "Delivered", deliveryDate: { gte: deliveredSince } },
      ],
    };

    const loads = await withOrg(ctx.orgId, async (tx) => {
      const rows = await tx.load.findMany({
        where,
        select: {
          id: true,
          loadNumber: true,
          status: true,
          origin: true,
          destination: true,
          pickupDate: true,
          deliveryDate: true,
          promisedDeliveryDate: true,
          vehicleInfo: true,
          vehicleColor: true,
          vehicleType: true,
          vin: true,
          delayReason: true,
          // COD truth is paymentMethod, NEVER paymentTerms. paymentTerms is the
          // free-text string off the source document ("COD", "Net 30", "Due on
          // Receipt") and is not updated when an operator flips BILL<->COD on an
          // existing load, so reading it would let the driver's badge disagree
          // with the authoritative column — the same defect the dispatch week
          // card documents.
          paymentMethod: true,
        },
      });
      if (rows.length === 0) return [];

      // Driver pay and gross, in integer CENTS (money.ts semantics — never
      // Float, never coerced). Absent Financials means UNKNOWN, which the
      // client renders as "—" rather than $0.00: a driver seeing zero pay would
      // reasonably think they are working for free.
      const financials = await tx.financials.findMany({
        where: { orgId: ctx.orgId, loadId: { in: rows.map((r) => r.id) } },
        select: { loadId: true, driverPay: true, grossRate: true },
      });
      const moneyByLoad = new Map(financials.map((f) => [f.loadId, f]));

      // Join each load's ACTIVE (non-Voided) inspection for the phase chips. One
      // scoped query for all loads, then map by loadId.
      const inspections = await tx.loadInspection.findMany({
        // prisma-not-ok: status is NOT NULL (default "Draft") — {not:"Voided"} drops no NULLs.
        where: { orgId: ctx.orgId, loadId: { in: rows.map((r) => r.id) }, status: { not: "Voided" } },
        select: { loadId: true, status: true, pickupSignedAt: true, deliverySignedAt: true },
      });
      const inspByLoad = new Map(inspections.map((i) => [i.loadId, i]));

      return rows.map((r) => {
        const insp = inspByLoad.get(r.id);
        const money = moneyByLoad.get(r.id);
        const isCod = r.paymentMethod === "COD";
        return {
          ...r,
          // Integer cents or null. null is UNKNOWN, never 0 (C-5).
          driverPayCents: money?.driverPay ?? null,
          // What the driver physically collects at delivery on a COD load: the
          // customer's gross, not the driver's share. Null on non-COD loads so
          // the client cannot accidentally render a collection amount for a
          // billed load.
          codAmountCents: isCod ? (money?.grossRate ?? null) : null,
          isCod,
          inspection: insp
            ? {
                status: insp.status,
                pickupSignedAt: insp.pickupSignedAt,
                deliverySignedAt: insp.deliverySignedAt,
              }
            : null,
        };
      });
    });

    // Order: InTransit → Pending(by pickupDate asc) → Delivered. Unknown statuses
    // sort last. Within a tier, earlier pickupDate first (nulls last).
    loads.sort((a, b) => {
      const sa = STATUS_ORDER[a.status] ?? 99;
      const sb = STATUS_ORDER[b.status] ?? 99;
      if (sa !== sb) return sa - sb;
      const pa = a.pickupDate ? a.pickupDate.getTime() : Number.POSITIVE_INFINITY;
      const pb = b.pickupDate ? b.pickupDate.getTime() : Number.POSITIVE_INFINITY;
      return pa - pb;
    });

    return NextResponse.json({ loads });
  } catch (error) {
    captureError(error, { scope: "api.tma.loads.GET", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to load your loads" }, { status: 500 });
  }
}
