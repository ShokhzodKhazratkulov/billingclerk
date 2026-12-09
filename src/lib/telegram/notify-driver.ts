/**
 * Assignment notification (TMA gap-fix A) — DM a driver when a load is
 * assigned/reassigned to them, best-effort.
 *
 * DELIBERATELY NEVER THROWS: the load save is payroll/dispatch truth and must
 * commit whether or not Telegram is reachable, the driver is linked, or the
 * driver bot is even configured. Every failure path is a silent skip or a
 * captured error — the CALLER just `await`s it after the tx commits (never
 * inside the tx: an external HTTP call inside a DB transaction holds the
 * connection hostage on Telegram latency).
 *
 * Resolution: Driver → TelegramUser (the RLS-EXEMPT identity map, read on bare
 * prisma exactly like require-tma.ts) scoped by orgId + driverId + role. No
 * row = driver not connected = skip silently (most drivers early on).
 */
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { formatDateUTC } from "@/lib/date-utils";
import { sendDriverLoadAssigned } from "@/lib/telegram/send-driver";
import { withOrg } from "@/lib/with-org";

export interface AssignedLoadInfo {
  id: string;
  loadNumber: string | null;
  vehicleInfo: string | null;
  origin: string | null;
  destination: string | null;
  pickupDate: Date | null;
}

/**
 * Best-effort "you've got a load" DM. Call AFTER the assignment tx commits,
 * only when the driver actually CHANGED to a non-null id (the caller owns that
 * transition check — this function would happily re-DM on every save).
 */
export async function notifyDriverAssigned(
  orgId: string,
  driverId: string,
  load: AssignedLoadInfo
): Promise<void> {
  // Unconfigured driver bot → feature dormant, not an error.
  if (!process.env.TELEGRAM_DRIVER_BOT_TOKEN) return;
  try {
    const link = await prisma.telegramUser.findFirst({
      where: { orgId, driverId, role: "driver" },
      select: { telegramId: true },
    });
    if (!link) return; // driver not connected to Telegram — silent skip

    const assignedVehicles = await withOrg(orgId, (tx) => tx.vehicle.findMany({
      where: { orgId, assignedLoadId: load.id, voidedAt: null },
      orderBy: { position: "asc" },
      select: { position: true, vehicleInfo: true, rawVin: true },
    }));
    const vehicleSummary = assignedVehicles.length > 0
      ? assignedVehicles.map((vehicle) =>
          vehicle.vehicleInfo?.trim() || vehicle.rawVin?.trim() || `Vehicle ${vehicle.position}`
        ).join(" • ")
      : load.vehicleInfo;

    await sendDriverLoadAssigned(link.telegramId, {
      loadId: load.id,
      loadNumber: load.loadNumber,
      vehicleInfo: vehicleSummary,
      origin: load.origin,
      destination: load.destination,
      pickupDateLabel: load.pickupDate ? formatDateUTC(load.pickupDate) : null,
    });
  } catch (error) {
    // Blocked bot, network blip, deleted chat — log it, never bubble it.
    captureError(error, {
      scope: "telegram.notifyDriverAssigned",
      extra: { orgId, driverId, loadId: load.id },
    });
  }
}
