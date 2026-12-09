/**
 * POST /api/loads/inspections/send {loadId, phase} — org-side "Send to driver
 * on Telegram" action (S5 web-capture retirement). Replaces the old copy-link
 * flow in the UI: instead of minting a URL for the dispatcher to paste
 * somewhere, this DMs the load's linked driver a Telegram button that opens
 * the Driver TMA straight to this load.
 *
 * Sequence:
 *   1. requireRole(admin/dispatcher/accountant) — same minting roles as the
 *      sibling POST /api/loads/inspections (accountants chase BOLs for billing).
 *   2. withOrg: load must be in-org AND have a driver assigned (409 otherwise —
 *      a BOL needs a named driver, same guard as the sibling route).
 *   3. TelegramUser lookup for that driverId (RLS-exempt bootstrap table, bare
 *      prisma, scoped by orgId+driverId in the app layer — the driver was
 *      already verified in-org by step 2). None found → 409 with the
 *      dispatcher-actionable "invite them" message; the UI renders this
 *      verbatim as the "Driver not connected" hint (C-2: enforced HERE, not
 *      just hidden in the UI).
 *   4. getOrCreateActiveInspection ONLY — no token is minted here. The TMA
 *      mints its OWN capture token on demand via POST /api/tma/inspections
 *      when the driver opens the load, so this route never hands a token (or
 *      any URL carrying one) to the web client — the fileKey/token boundary
 *      stays server-to-server (S5 invariant).
 *   5. sendDriverInspectionRequest DMs the driver a button that deep-links (or
 *      falls back to a plain TMA open) to this load. A hard Telegram send
 *      failure (blocked bot, deactivated account, etc.) is caught and
 *      surfaced as a 502 with an actionable message — never swallowed.
 *   6. logAction loadInspection.send inside the same withOrg tx.
 *
 * NOTE on the sibling route (POST /api/loads/inspections): its POST handler
 * (web-link mint/rotate) is left INTACT for API compatibility — the org UI no
 * longer calls it (this route is what the drawer's "Send to driver" button
 * hits post-TMA-pivot), but nothing here deletes or repurposes its behavior.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import { requireRole } from "@/lib/require-role";
import { parseOr400, inspectionLinkCreateSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { getOrCreateActiveInspection, VehicleSelectionRequiredError } from "@/lib/inspection";
import { sendDriverInspectionRequest, type InspectionPhase as DriverBotPhase } from "@/lib/telegram/send-driver";
import type { InspectionPhase } from "@/lib/inspection-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** send-driver.ts speaks lowercase phase tokens; the rest of the app (and this
 *  route's own request body) speaks "Pickup"/"Delivery". Translate at the
 *  boundary rather than let the two vocabularies leak into each other. */
function toDriverBotPhase(phase: InspectionPhase): DriverBotPhase {
  return phase === "Pickup" ? "pickup" : "delivery";
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(inspectionLinkCreateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;

    const prep = await withOrg(org.orgId, async (tx) => {
      // Verify the load is in THIS org first — a cross-org loadId is a clean
      // 404, not a leaked cross-tenant driver/inspection.
      const load = await tx.load.findFirst({
        where: { id: parsed.loadId, orgId: org.orgId },
        select: {
          id: true,
          driverId: true,
          loadNumber: true,
          vehicleInfo: true,
          vehicleColor: true,
        },
      });
      if (!load) return { outcome: "not_found" as const };
      if (!load.driverId) return { outcome: "no_driver" as const };

      const inspection = await getOrCreateActiveInspection(org.orgId, parsed.loadId, tx, parsed.vehicleId);
      return { outcome: "ok" as const, load, inspectionId: inspection.id };
    });

    if (prep.outcome === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (prep.outcome === "no_driver") {
      return NextResponse.json(
        { error: "Assign a driver to this load before sending an inspection request" },
        { status: 409 }
      );
    }

    const { load, inspectionId } = prep;
    // driverId is non-null past this point (the no_driver branch returned above).
    const driverId = load.driverId as string;

    // TelegramUser is the RLS-exempt bootstrap table (bare prisma); the driver
    // row itself was already verified in-org above, so orgId+driverId is the
    // sufficient app-layer scope (no cross-tenant read possible here).
    const [telegramLink, driver] = await Promise.all([
      prisma.telegramUser.findFirst({
        where: { orgId: org.orgId, driverId, role: "driver" },
        select: { telegramId: true },
      }),
      withOrg(org.orgId, (tx) =>
        tx.driver.findFirst({ where: { id: driverId, orgId: org.orgId }, select: { name: true } })
      ),
    ]);

    if (!telegramLink) {
      return NextResponse.json(
        {
          error:
            "Driver isn't connected to Telegram — send them an invite from the Drivers page",
        },
        { status: 409 }
      );
    }

    const vehicleInfo = [load.vehicleColor, load.vehicleInfo].filter(Boolean).join(" ") || null;

    try {
      await sendDriverInspectionRequest(telegramLink.telegramId, {
        loadId: load.id,
        loadNumber: load.loadNumber,
        phase: toDriverBotPhase(parsed.phase),
        vehicleInfo,
      });
    } catch (sendError) {
      captureError(sendError, {
        scope: "api.loads.inspections.send.telegramSend",
        extra: { orgId: org.orgId, loadId: load.id, driverId },
      });
      return NextResponse.json(
        { error: "Couldn't reach the driver on Telegram" },
        { status: 502 }
      );
    }

    const sentAt = new Date();
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "loadInspection.send",
          entityType: "LoadInspection",
          entityId: inspectionId,
          changes: { loadId: parsed.loadId, phase: parsed.phase, driverId },
          route: "POST /api/loads/inspections/send",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );

    return NextResponse.json({
      ok: true,
      sentTo: driver?.name ?? "the driver",
      at: sentAt.toISOString(),
    });
  } catch (error) {
    if (error instanceof VehicleSelectionRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    captureError(error, { scope: "api.loads.inspections.send.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to send inspection request" }, { status: 500 });
  }
}
