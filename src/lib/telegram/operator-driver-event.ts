import { captureError } from "@/lib/observe";
import { appUrl, esc } from "@/lib/telegram/format";
import { notifyOperator } from "@/lib/telegram/notify-operator";
import { withOrg } from "@/lib/with-org";

export type OperatorDriverEvent =
  | "Location check-in"
  | "Picked up / in transit"
  | "Delay reported"
  | "Delay cleared"
  | "Marked delivered"
  | "Pickup inspection signed"
  | "Delivery inspection signed";

/**
 * Resolve a driver-event message after its owning write commits, then notify the
 * operator. This helper is deliberately total: even the context lookup is
 * best-effort, so a notification failure can never change the write response.
 */
export async function notifyOperatorDriverEvent(
  orgId: string,
  loadId: string,
  event: OperatorDriverEvent,
  detail?: string
): Promise<void> {
  try {
    const load = await withOrg(orgId, (tx) =>
      tx.load.findFirst({
        where: { id: loadId, orgId },
        select: {
          loadNumber: true,
          driverAssigned: true,
          driver: { select: { name: true } },
        },
      })
    );
    if (!load) return;

    const order = load.loadNumber?.trim() || loadId;
    const driver = load.driver?.name?.trim() || load.driverAssigned?.trim() || "Unassigned";
    const link = appUrl(`/dispatch?load=${encodeURIComponent(loadId)}`);
    const detailLine = detail?.trim() ? `\n${esc(detail.trim())}` : "";
    await notifyOperator(`🚚 <b>${esc(event)}</b>\nOrder #${esc(order)} · Driver: ${esc(driver)}${detailLine}\n<a href="${esc(link)}">Open load</a>`);
  } catch (error) {
    captureError(error, {
      scope: "telegram.notifyOperatorDriverEvent",
      extra: { orgId, loadId, event },
    });
  }
}
