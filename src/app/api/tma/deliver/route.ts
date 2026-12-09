import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
/**
 * POST /api/tma/deliver {loadId} — the driver marks their own InTransit load
 * Delivered from the Mini App (S2).
 *
 * Auth: requireTma. State machine is SERVER-ENFORCED (C-2/C-7): the transition is
 * an updateMany whose WHERE carries {id, orgId, driverId, status:"InTransit"} —
 * count 0 means the load isn't InTransit (409, wrong state) OR isn't the driver's
 * (404, not owned/not found); we discriminate with a follow-up scoped read.
 *
 * The CUSTODY gates come from the SHARED loadCustodyGate (src/lib/mobile/
 * load-custody-gate.ts) — the same manifest walk and COD rule the native app's
 * `complete` command runs. This route is the Mini App's front door to the same
 * transition, so it must refuse on identical terms (C-39): it previously read a
 * single `take: 1` inspection and never asked about COD.
 *
 * The → Delivered side-effects (dueDate derivation + deliveryDate stamp-once) come
 * from the SHARED applyDeliveredPatch (src/lib/load-status.ts) — the SAME helper
 * the web PUT uses, so the two surfaces can never drift. Applied in the SAME
 * withOrg tx as the status flip + audit.
 *
 * DELIBERATELY does NOT auto-generate an invoice: the web PUT doesn't either
 * (only the bot's mark-delivered path does), and the TMA matches the web PUT
 * semantics. Invoicing stays an explicit org-side action.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireTma, tmaAuditActor } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { parseOr400, tmaDeliverSchema } from "@/lib/validation";
import { applyDeliveredPatch, DELIVERED_DELAY_CLEAR } from "@/lib/load-status";
import { notifyOperatorDriverEvent } from "@/lib/telegram/operator-driver-event";
import { createLoadCheckin } from "@/lib/load-checkin-server";
import {
  custodyGateLoadSelect,
  custodyGateMessage,
  loadCustodyGate,
} from "@/lib/mobile/load-custody-gate";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import { recordPtiDirectDelivery } from "@/lib/pti-operation-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DELIVERY_EVIDENCE_MESSAGE =
  "Sign the complete pickup and delivery inspections before completion.";

export async function POST(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const parsed = parseOr400(tmaDeliverSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    const now = new Date();
    const outcome = await withOrg(ctx.orgId, async (tx) => {
      // The list excludes Trip work, but a stale/deep-linked client can still
      // call this route directly. Serialize against Trip membership first.
      // Shared dispatch/Trip prefix: load owner → Driver → PTI settings.
      await takeLoadOwnerLock(tx, ctx.orgId, parsed.loadId);
      const assignment = await tx.load.findFirst({
        where: { id: parsed.loadId, orgId: ctx.orgId, ...(ctx.driverId ? { driverId: ctx.driverId } : {}) },
        select: { driverId: true },
      });
      if (!assignment) return { kind: "not_found" } as const;
      await lockLoadDriverRowsTx(tx, ctx.orgId, [assignment.driverId]);
      // Read current state (scoped to the driver for a driver, org for an owner)
      // before resolving Trip metadata. Otherwise a driver who guesses another
      // Load id can distinguish Trip membership and learn its Trip number/id.
      // A miss here → not owned / not found → 404.
      const current = await tx.load.findFirst({
        where: {
          id: parsed.loadId,
          orgId: ctx.orgId,
          ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
        },
        select: {
          id: true,
          driverId: true,
          status: true,
          paymentTerms: true,
          deliveryDate: true,
          ...custodyGateLoadSelect,
        },
        // financials pulled separately so applyDeliveredPatch sees its dueDate.
      });
      if (!current || current.driverId !== assignment.driverId) return { kind: "not_found" as const };
      // Now that the caller's row scope is proven, enforce the execution owner
      // at the write boundary (C-2) without creating a cross-driver oracle (C-6).
      const tripOwner = await readActiveTripOwner(tx, ctx.orgId, parsed.loadId);
      if (tripOwner) return { kind: "trip_owned" as const, tripOwner };
      if (current.status !== "InTransit") return { kind: "conflict" as const };
      // The SAME gates the native `complete` command runs: every assigned,
      // non-waived vehicle signed for BOTH phases, and cash owed at the door
      // resolved. Previously this route read one `take: 1` inspection and never
      // asked about COD, so a three-car load could go Delivered with two cars
      // uninspected and a COD load with nobody having said what happened to the
      // money.
      const gate = loadCustodyGate("Delivery", current);
      if (gate) {
        return {
          kind: "evidence_required" as const,
          message: custodyGateMessage(gate, DELIVERY_EVIDENCE_MESSAGE),
        };
      }

      const financials = await tx.financials.findFirst({
        where: { orgId: ctx.orgId, loadId: parsed.loadId },
        select: { dueDate: true },
      });

      const patch = applyDeliveredPatch(
        current,
        financials ?? null,
        { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
        now
      );

      // Status flip guarded on {driverId?, status:"InTransit"} — atomic; a
      // concurrent flip loses the race (count 0 → conflict).
      const res = await tx.load.updateMany({
        where: {
          id: parsed.loadId,
          orgId: ctx.orgId,
          status: "InTransit",
          ...(ctx.driverId ? { driverId: ctx.driverId } : {}),
        },
        data: {
          status: "Delivered",
          ...DELIVERED_DELAY_CLEAR,
          ...(patch.stampDeliveryDate ? { deliveryDate: now } : {}),
        },
      });
      if (res.count === 0) return { kind: "conflict" as const };
      await recordPtiDirectDelivery({ ...tmaAuditActor(ctx), role: ctx.role, driverId: current.driverId }, parsed.loadId, now, tx);

      // An auto due-date (from payment terms) lands on the Financials row. Upsert
      // so a load with no financials yet still records the due date without
      // creating a junk money row (grossRate 0 mirrors the web PUT's autoDueDate
      // -only upsert branch).
      if (patch.autoDueDate) {
        await tx.financials.upsert({
          where: { loadId: parsed.loadId },
          create: {
            orgId: ctx.orgId,
            loadId: parsed.loadId,
            grossRate: 0,
            driverPay: 0,
            netProfit: 0,
            dueDate: patch.autoDueDate,
          },
          update: { dueDate: patch.autoDueDate },
        });
      }

      // OPTIONAL delivery geo-stamp. Recorded as a normal check-in breadcrumb
      // so it lands on the existing dispatcher timeline instead of inventing a
      // second location shape. Best-effort by design: LocationManager is
      // version- and permission-gated, so a missing or rejected fix must never
      // fail a delivery that already committed above. Its own throttle/no-driver
      // outcomes are non-fatal here for the same reason.
      const hasFix = typeof parsed.lat === "number" && typeof parsed.lng === "number";
      if (hasFix) {
        await createLoadCheckin(tx, {
          orgId: ctx.orgId,
          loadId: parsed.loadId,
          requiredDriverId: ctx.driverId,
          source: "gps",
          lat: parsed.lat as number,
          lng: parsed.lng as number,
          accuracy: parsed.accuracy ?? null,
          note: "Delivery location",
        });
      }

      await logAction(
        tmaAuditActor(ctx),
        {
          action: "load.deliver",
          entityType: "Load",
          entityId: parsed.loadId,
          changes: { after: { status: "Delivered" }, via: "tma", geoStamped: hasFix },
          route: "POST /api/tma/deliver",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { kind: "ok" as const };
    });

    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (outcome.kind === "conflict") {
      return NextResponse.json(
        { error: "This load isn't in transit — it can't be marked delivered." },
        { status: 409 }
      );
    }
    if (outcome.kind === "trip_owned") {
      return NextResponse.json(
        {
          error: `This Load is controlled by ${outcome.tripOwner.tripNumber}. Open the Trip to complete delivery.`,
          code: "LOAD_TRIP_OWNED",
          tripId: outcome.tripOwner.tripId,
        },
        { status: 409 }
      );
    }
    if (outcome.kind === "evidence_required") {
      return NextResponse.json({ error: outcome.message }, { status: 409 });
    }
    await notifyOperatorDriverEvent(ctx.orgId, parsed.loadId, "Marked delivered");
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.tma.deliver.POST", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to mark delivered" }, { status: 500 });
  }
}
