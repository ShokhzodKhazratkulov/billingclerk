import { formatUSD } from "./money";
import { operationalMoney } from "./load-money";
import { loadStatusLabel } from "./status-colors";

export type DispatchCardUrgency = "late" | "at-risk" | "none";

export interface DispatchCardAccessibleLoad {
  id: string;
  loadNumber: string | null;
  customerName: string;
  origin: string | null;
  destination: string | null;
  status: string;
  paymentMethod: string | null;
  driverId: string | null;
  driver: { name: string } | null;
  financials?: { grossRate?: number | null } | null;
  compensation?: {
    allocatedGrossCents?: number | null;
    driverPayCents?: number | null;
    netProfitCents?: number | null;
    allocationStatus?: string | null;
  } | null;
}

/**
 * One spoken summary for the two dense Dispatch card surfaces. The wrapper's
 * aria-label replaces descendant text, so it must carry the same operational
 * signals a sighted dispatcher scans instead of only the route.
 */
export function dispatchCardAccessibleSummary(
  load: DispatchCardAccessibleLoad,
  urgency: DispatchCardUrgency,
  vehicleCount?: number
): string {
  const money = operationalMoney(load);
  const parts = [
    `Load ${load.loadNumber || load.id}`,
    load.customerName,
    `${load.origin || "unknown origin"} to ${load.destination || "unknown destination"}`,
    `Status ${loadStatusLabel(load.status)}`,
  ];

  if (urgency === "late") parts.push("Late");
  if (urgency === "at-risk") parts.push("At risk");
  if (vehicleCount && vehicleCount > 1) parts.push(`${vehicleCount} vehicles`);
  if (load.paymentMethod) parts.push(`Payment ${load.paymentMethod}`);
  if (money) {
    parts.push(`Gross ${formatUSD(money.gross)}`);
  }
  parts.push(`Driver ${load.driver?.name ?? (load.driverId ? "assigned" : "unassigned")}`);

  return parts.join(". ");
}
