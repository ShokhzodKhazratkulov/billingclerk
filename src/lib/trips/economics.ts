/** Pure Trip gross and contribution calculations. */
import { MoneyError, contributionCents as signedContribution } from "../money";
import type { TripEconomics, TripGrossLine, TripMoneyLoad } from "./types";

function confirmedGrossLine(load: TripMoneyLoad): TripGrossLine {
  const compensation = load.compensation;
  if (!compensation || compensation.allocationStatus !== "Confirmed") {
    throw new MoneyError(
      `trip economics: load ${load.id} must have Confirmed LoadCompensation`
    );
  }
  const grossCents = compensation.allocatedGrossCents;
  if (!Number.isSafeInteger(grossCents) || (grossCents as number) < 0) {
    throw new MoneyError(
      `trip economics: load ${load.id} has invalid allocatedGrossCents ${grossCents}`
    );
  }
  return { loadId: load.id, grossCents: grossCents as number };
}

/**
 * Sum the canonical P6 LoadCompensation grain for active TripLoads.
 * There is intentionally no legacy Financials/operationalMoney fallback.
 */
export function tripGrossByLoad(loads: readonly TripMoneyLoad[]): TripGrossLine[] {
  const seen = new Set<string>();
  return loads.map((load) => {
    if (seen.has(load.id)) {
      throw new MoneyError(`trip economics: load ${load.id} appears more than once`);
    }
    seen.add(load.id);
    return confirmedGrossLine(load);
  });
}

export function tripGrossCents(loads: readonly TripMoneyLoad[]): number {
  let total = 0;
  for (const line of tripGrossByLoad(loads)) {
    total += line.grossCents;
    if (!Number.isSafeInteger(total)) {
      throw new MoneyError("trip economics: gross total exceeds safe integer cents");
    }
  }
  return total;
}

export function calculateTripEconomics(
  loads: readonly TripMoneyLoad[],
  driverPayCents: number | null = null
): TripEconomics {
  const grossByLoad = tripGrossByLoad(loads);
  const grossCents = grossByLoad.reduce((total, line) => {
    const next = total + line.grossCents;
    if (!Number.isSafeInteger(next)) {
      throw new MoneyError("trip economics: gross total exceeds safe integer cents");
    }
    return next;
  }, 0);

  return {
    grossCents,
    grossByLoad,
    driverPayCents,
    contributionCents:
      driverPayCents == null ? null : signedContribution(grossCents, driverPayCents),
  };
}
