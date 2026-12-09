/**
 * Client-safe Trip rows for driver statements.
 *
 * A Trip row is a real multi-load execution unit. It is intentionally separate
 * from StatementLoadRow, whose historical `trips` wire key is retained for old
 * clients even though those rows represent direct Loads. All money and the pay
 * explanation here come from the frozen TripCompensation snapshot.
 */
import type { Cents } from "./money";
import { formatUSD } from "./money";

export interface StatementTripLoadInput {
  loadId: string;
  loadNumber: string | null;
  customerName: string;
}

export interface StatementTripInput {
  tripId: string;
  tripNumber: string;
  completedAt: string;
  grossCents: Cents;
  driverEarningCents: Cents;
  contributionCents: Cents;
  payBasisLabel: string;
  vehicleCount: number;
  pickupCount: number;
  deliveryCount: number;
  brokerCount: number;
  loads: StatementTripLoadInput[];
}

export type StatementTripRow = StatementTripInput;

export interface TripCompensationStatementDisplay {
  payBasisLabel: string;
  vehicleCount: number;
}

const COMPONENT_KINDS = new Set([
  "percentGross",
  "flatTrip",
  "flatLoad",
  "vehicle",
  "mile",
  "stop",
  "manual",
]);

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function formatPercentBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = bps % 100;
  return fraction === 0
    ? `${whole}%`
    : `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}%`;
}

function componentLabel(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.kind !== "string" || !COMPONENT_KINDS.has(row.kind)) return null;
  if (!nonNegativeInteger(row.amountCents)) return null;

  switch (row.kind) {
    case "percentGross":
      return nonNegativeInteger(row.percentBps) && row.percentBps <= 10_000
        ? `${formatPercentBps(row.percentBps)} of Trip gross`
        : null;
    case "flatTrip":
      return nonNegativeInteger(row.rateCents)
        ? `${formatUSD(row.rateCents)} per Trip`
        : null;
    case "flatLoad":
      return nonNegativeInteger(row.rateCents) && nonNegativeInteger(row.units)
        ? `${formatUSD(row.rateCents)} × ${row.units} load${row.units === 1 ? "" : "s"}`
        : null;
    case "vehicle":
      return nonNegativeInteger(row.rateCents) && nonNegativeInteger(row.units)
        ? `${formatUSD(row.rateCents)} × ${row.units} vehicle${row.units === 1 ? "" : "s"}`
        : null;
    case "mile":
      return nonNegativeInteger(row.rateCents) && nonNegativeInteger(row.units)
        ? `${formatUSD(row.rateCents)}/mi × ${row.units.toLocaleString("en-US")} mi`
        : null;
    case "stop":
      return nonNegativeInteger(row.rateCents) && nonNegativeInteger(row.units)
        ? `${formatUSD(row.rateCents)} × ${row.units} stop${row.units === 1 ? "" : "s"}`
        : null;
    case "manual":
      return `Manual Trip pay (${formatUSD(row.amountCents)})`;
    default:
      return null;
  }
}

/**
 * Parse only the immutable fields a statement needs. Returning null is a hard
 * signal to the server read path: it must not invent a rate or silently fall
 * back to Driver.marginPercent when the frozen Trip basis is malformed.
 */
export function tripCompensationStatementDisplay(
  value: unknown
): TripCompensationStatementDisplay | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const snapshot = value as Record<string, unknown>;
  const context = snapshot.context;
  const calculation = snapshot.calculation;
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  if (!calculation || typeof calculation !== "object" || Array.isArray(calculation)) return null;
  const vehicleCount = (context as Record<string, unknown>).vehicleCount;
  const components = (calculation as Record<string, unknown>).components;
  if (!nonNegativeInteger(vehicleCount) || !Array.isArray(components) || components.length === 0) {
    return null;
  }
  const labels = components.map(componentLabel);
  if (labels.some((label) => label == null)) return null;
  return {
    payBasisLabel: labels.join(" + "),
    vehicleCount,
  };
}
