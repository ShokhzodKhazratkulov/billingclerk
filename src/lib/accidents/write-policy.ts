import {
  ADJUDICATION_FIELDS,
  type DriverCondition,
} from "./vocabulary";
import {
  needsDotRegisterIdentity,
  postAccidentTestRequiredByRule,
  type DotRecordabilityFacts,
} from "./rules";
import { refuse, type AccidentResult } from "./refusal";

export function owns(input: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(input, key);
}

export function assertAdjudicationAccess(
  input: object,
  adjudicationAllowed: boolean
): void {
  if (
    !adjudicationAllowed &&
    ADJUDICATION_FIELDS.some((field) => owns(input, field))
  ) {
    throw new Error(
      "adjudication fields reached the accident writer without authorization"
    );
  }
}

export function derivedDrugTestRequired(input: {
  driverNameSnapshot: string | null;
  driverCondition: DriverCondition;
  fatalities: number;
  injuries: number;
  towAway: boolean;
  driverReceivedMovingTrafficCitationWithin32Hours: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  part382CoveredAndSafetySensitive: boolean | null;
  excludedActivityOnly: boolean | null;
  requested: boolean | undefined;
}): AccidentResult<{ required: boolean }> {
  if (!input.driverNameSnapshot?.trim() || input.driverCondition === "Fatality") {
    if (input.requested === true) {
      return refuse("drug-test-driver-ineligible", {
        reason: input.driverNameSnapshot?.trim()
          ? "driver-not-surviving"
          : "driver-required",
      });
    }
    return { ok: true, required: false };
  }
  const rule = postAccidentTestRequiredByRule(input);
  if (input.requested === false && rule) {
    return refuse("drug-test-required-by-rule", { rule: "382.303" });
  }
  return { ok: true, required: rule || input.requested === true };
}

export function validateDotRegisterIdentity(
  facts: DotRecordabilityFacts & {
    driverNameSnapshot: string | null;
    city: string | null;
    state: string | null;
  }
): AccidentResult<Record<never, never>> {
  if (!needsDotRegisterIdentity(facts)) return { ok: true };
  if (!facts.driverNameSnapshot?.trim()) return refuse("driver-name-required");
  if (!facts.city || !facts.state) {
    return refuse("accident-location-required", {
      fields: [!facts.city ? "city" : null, !facts.state ? "state" : null].filter(
        Boolean
      ),
    });
  }
  return { ok: true };
}

export function auditContext(actor: {
  route: string;
  ip?: string;
  userAgent?: string;
}) {
  return {
    route: actor.route,
    ip: actor.ip,
    userAgent: actor.userAgent,
  };
}
