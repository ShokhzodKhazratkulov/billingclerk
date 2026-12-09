/** Pure trip-policy resolution and driver-pay computation. */
import { MoneyError, contributionCents, roundCents } from "../money";
import type {
  CompensationComponent,
  TripCompensationCalculation,
  TripCompensationContext,
  TripCompensationPolicyInput,
} from "./types";

export type TripCompensationErrorCode =
  | "policy_not_found"
  | "policy_shape_invalid"
  | "context_invalid"
  | "mileage_missing"
  | "manual_pay_missing"
  | "unsafe_amount";

export class TripCompensationError extends MoneyError {
  constructor(readonly code: TripCompensationErrorCode, message: string) {
    super(message);
    this.name = "TripCompensationError";
  }
}

/** Prisma `Int` persists as PostgreSQL INTEGER, not a JavaScript safe integer. */
export const TRIP_COMPENSATION_DB_INT_MAX = 2_147_483_647;

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TripCompensationError(
      "context_invalid",
      `${label} must be a non-negative safe integer, got ${value}`
    );
  }
  return value;
}

function requiredRate(
  value: number | null | undefined,
  label: string
): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TripCompensationError(
      "policy_shape_invalid",
      `${label} must be non-negative safe integer cents`
    );
  }
  return value as number;
}

function multiplyRate(rateCents: number, units: number, label: string): number {
  const rounded = roundCents(rateCents * units);
  if (!Number.isSafeInteger(rounded)) {
    throw new TripCompensationError("unsafe_amount", `${label} exceeds safe integer cents`);
  }
  return rounded;
}

function percentComponent(grossCents: number, percentBps: number): CompensationComponent {
  if (!Number.isSafeInteger(percentBps) || percentBps < 0 || percentBps > 10_000) {
    throw new TripCompensationError(
      "policy_shape_invalid",
      `percentBps must be an integer from 0 to 10000, got ${percentBps}`
    );
  }
  // percentBps is the DRIVER'S share. It is deliberately not converted through
  // Driver.marginPercent, whose polarity is the company's keep.
  const product = grossCents * percentBps;
  if (!Number.isSafeInteger(product)) {
    throw new TripCompensationError(
      "unsafe_amount",
      "PercentGross intermediate exceeds safe integer precision"
    );
  }
  const amountCents = roundCents(product / 10_000);
  if (!Number.isSafeInteger(amountCents)) {
    throw new TripCompensationError("unsafe_amount", "PercentGross exceeds safe integer cents");
  }
  return { kind: "percentGross", amountCents, percentBps };
}

function flatComponent(rateCents: number): CompensationComponent {
  return { kind: "flatTrip", amountCents: rateCents, units: 1, rateCents };
}

function unitComponent(
  kind: "flatLoad" | "vehicle" | "mile" | "stop",
  rateCents: number,
  units: number
): CompensationComponent {
  return {
    kind,
    amountCents: multiplyRate(rateCents, units, kind),
    units,
    rateCents,
  };
}

function validateContext(context: TripCompensationContext): void {
  nonNegativeInteger(context.grossBasisCents, "grossBasisCents");
  if (context.grossBasisCents > TRIP_COMPENSATION_DB_INT_MAX) {
    throw new TripCompensationError(
      "unsafe_amount",
      "Trip gross exceeds the PostgreSQL integer-cents limit"
    );
  }
  nonNegativeInteger(context.loadCount, "loadCount");
  nonNegativeInteger(context.vehicleCount, "vehicleCount");
  nonNegativeInteger(context.stopCount, "stopCount");
  if (context.mileageBasisMiles != null) {
    nonNegativeInteger(context.mileageBasisMiles, "mileageBasisMiles");
  }
  if (context.manualDriverPayCents != null) {
    nonNegativeInteger(context.manualDriverPayCents, "manualDriverPayCents");
  }
}

function mileageUnits(context: TripCompensationContext): number {
  if (context.mileageBasisMiles == null) {
    throw new TripCompensationError(
      "mileage_missing",
      "Complete segment mileage is required for mileage-based compensation"
    );
  }
  return context.mileageBasisMiles;
}

function policyComponents(
  policy: TripCompensationPolicyInput,
  context: TripCompensationContext
): CompensationComponent[] {
  switch (policy.basis) {
    case "PercentGross":
      if (policy.percentBps == null) {
        throw new TripCompensationError(
          "policy_shape_invalid",
          "PercentGross policy requires percentBps"
        );
      }
      return [percentComponent(context.grossBasisCents, policy.percentBps)];
    case "FlatPerTrip": {
      return [flatComponent(requiredRate(policy.flatCents, "flatCents"))];
    }
    case "FlatPerLoad": {
      const rate = requiredRate(policy.flatCents, "flatCents");
      return [unitComponent("flatLoad", rate, context.loadCount)];
    }
    case "PerVehicle": {
      const rate = requiredRate(policy.perVehicleCents, "perVehicleCents");
      return [unitComponent("vehicle", rate, context.vehicleCount)];
    }
    case "PerMile": {
      const rate = requiredRate(policy.perMileCents, "perMileCents");
      return [unitComponent("mile", rate, mileageUnits(context))];
    }
    case "PerStop": {
      const rate = requiredRate(policy.perStopCents, "perStopCents");
      return [unitComponent("stop", rate, context.stopCount)];
    }
    case "Manual": {
      if (context.manualDriverPayCents == null) {
        throw new TripCompensationError("manual_pay_missing", "Manual driver pay is required");
      }
      return [{ kind: "manual", amountCents: context.manualDriverPayCents }];
    }
    case "Hybrid": {
      const components: CompensationComponent[] = [];
      if (policy.percentBps != null) {
        components.push(percentComponent(context.grossBasisCents, policy.percentBps));
      }
      if (policy.flatCents != null) {
        components.push(flatComponent(requiredRate(policy.flatCents, "flatCents")));
      }
      if (policy.perVehicleCents != null) {
        components.push(
          unitComponent(
            "vehicle",
            requiredRate(policy.perVehicleCents, "perVehicleCents"),
            context.vehicleCount
          )
        );
      }
      if (policy.perMileCents != null) {
        components.push(
          unitComponent(
            "mile",
            requiredRate(policy.perMileCents, "perMileCents"),
            mileageUnits(context)
          )
        );
      }
      if (policy.perStopCents != null) {
        components.push(
          unitComponent(
            "stop",
            requiredRate(policy.perStopCents, "perStopCents"),
            context.stopCount
          )
        );
      }
      if (components.length === 0) {
        throw new TripCompensationError(
          "policy_shape_invalid",
          "Hybrid policy must configure at least one pay component"
        );
      }
      return components;
    }
  }
}

/**
 * The single resolver used by preview and confirm. A missing policy is accepted
 * only when the caller supplies explicit manual pay; it never falls back to the
 * opposite-polarity legacy Driver.marginPercent.
 */
export function calculateTripCompensation(
  policy: TripCompensationPolicyInput | null,
  context: TripCompensationContext
): TripCompensationCalculation {
  validateContext(context);
  if (!policy && context.manualDriverPayCents == null) {
    throw new TripCompensationError(
      "policy_not_found",
      "No resolvable Trip compensation policy exists for this driver"
    );
  }

  const basis = policy?.basis ?? "Manual";
  const components = policy
    ? policyComponents(policy, context)
    : [{ kind: "manual" as const, amountCents: context.manualDriverPayCents as number }];
  let driverPayCents = 0;
  for (const component of components) {
    driverPayCents += component.amountCents;
    if (!Number.isSafeInteger(driverPayCents) || driverPayCents > TRIP_COMPENSATION_DB_INT_MAX) {
      throw new TripCompensationError(
        "unsafe_amount",
        "Driver pay exceeds the PostgreSQL integer-cents limit"
      );
    }
  }

  return {
    policyId: policy?.id ?? null,
    basis,
    grossBasisCents: context.grossBasisCents,
    driverPayCents,
    contributionCents: contributionCents(context.grossBasisCents, driverPayCents),
    components,
  };
}
