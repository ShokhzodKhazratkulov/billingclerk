/** Client-safe contracts for Trip compensation policy, preview, and commands. */
import { z } from "zod";
import type { Cents } from "../money";
import type { TripCompensationCalculation } from "./types";
import { compensationBasisSchema } from "./vocabulary";

const idSchema = z.string().trim().min(1).max(191);
const centsSchema = z.number().int().nonnegative().max(2_147_483_647);
const optionalCentsSchema = centsSchema.nullable().optional();
const timestampSchema = z.string().datetime();

export const tripCompensationPolicyQuerySchema = z.object({
  driverId: idSchema.optional(),
}).strict();

export const tripCompensationPolicyRevisionSchema = z
  .object({
    driverId: idSchema,
    basis: compensationBasisSchema,
    percentBps: z.number().int().min(0).max(10_000).nullable().optional(),
    flatCents: optionalCentsSchema,
    perVehicleCents: optionalCentsSchema,
    perMileCents: optionalCentsSchema,
    perStopCents: optionalCentsSchema,
    effectiveFrom: timestampSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const present = (key: keyof typeof value) => value[key] != null;
    const requireOnly = (
      required: keyof typeof value,
      forbidden: Array<keyof typeof value>
    ) => {
      if (!present(required)) {
        context.addIssue({ code: "custom", path: [required], message: `${required} is required` });
      }
      for (const key of forbidden) {
        if (present(key)) {
          context.addIssue({ code: "custom", path: [key], message: `${key} is not valid for ${value.basis}` });
        }
      }
    };
    const rates = [
      "percentBps",
      "flatCents",
      "perVehicleCents",
      "perMileCents",
      "perStopCents",
    ] as const;
    switch (value.basis) {
      case "PercentGross":
        requireOnly("percentBps", rates.filter((key) => key !== "percentBps"));
        break;
      case "FlatPerTrip":
      case "FlatPerLoad":
        requireOnly("flatCents", rates.filter((key) => key !== "flatCents"));
        break;
      case "PerVehicle":
        requireOnly("perVehicleCents", rates.filter((key) => key !== "perVehicleCents"));
        break;
      case "PerMile":
        requireOnly("perMileCents", rates.filter((key) => key !== "perMileCents"));
        break;
      case "PerStop":
        requireOnly("perStopCents", rates.filter((key) => key !== "perStopCents"));
        break;
      case "Hybrid":
        if (!rates.some(present)) {
          context.addIssue({ code: "custom", message: "Hybrid requires at least one pay component" });
        }
        break;
      case "Manual":
        for (const key of rates) {
          if (present(key)) {
            context.addIssue({ code: "custom", path: [key], message: `${key} is not valid for Manual` });
          }
        }
        break;
    }
  });

export const endTripCompensationPolicySchema = z.object({
  driverId: idSchema,
  effectiveTo: timestampSchema.optional(),
}).strict();

export const tripCompensationPreviewSchema = z.object({
  manualDriverPayCents: optionalCentsSchema,
}).strict();

export const tripCompensationConfirmSchema = z.object({
  requestId: idSchema,
  manualDriverPayCents: optionalCentsSchema,
}).strict();

export const tripCompensationVoidSchema = z.object({
  requestId: idSchema,
  reason: z.string().trim().min(3).max(500),
}).strict();

export type TripCompensationPolicyRevisionInput = z.infer<
  typeof tripCompensationPolicyRevisionSchema
>;
export type TripCompensationConfirmInput = z.infer<typeof tripCompensationConfirmSchema>;
export type TripCompensationVoidInput = z.infer<typeof tripCompensationVoidSchema>;

export interface TripCompensationPolicyView {
  id: string;
  driverId: string;
  driverName: string;
  executionScope: "Trip";
  basis: TripCompensationPolicyRevisionInput["basis"];
  percentBps: number | null;
  flatCents: Cents | null;
  perVehicleCents: Cents | null;
  perMileCents: Cents | null;
  perStopCents: Cents | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

const policyViewSchema = z.object({
  id: idSchema,
  driverId: idSchema,
  driverName: z.string(),
  executionScope: z.literal("Trip"),
  basis: compensationBasisSchema,
  percentBps: z.number().int().min(0).max(10_000).nullable(),
  flatCents: centsSchema.nullable(),
  perVehicleCents: centsSchema.nullable(),
  perMileCents: centsSchema.nullable(),
  perStopCents: centsSchema.nullable(),
  effectiveFrom: timestampSchema,
  effectiveTo: timestampSchema.nullable(),
});

/**
 * GET /api/trips/compensation-policies, validated on ARRIVAL in the browser.
 *
 * Same C-5 reasoning as the preview response: a policy row whose `flatCents`
 * arrived as a string or went missing would render through `formatUSD` as
 * "$0.00" — a rate the org never set. A body this build cannot read is named as
 * skew instead of drawn. Unknown keys are tolerated so an additive server field
 * cannot blind the settings surface.
 */
export const tripCompensationPolicyListResponseSchema = z.object({
  policies: z.array(policyViewSchema),
});

export type TripCompensationPolicyListParse =
  | { ok: true; value: TripCompensationPolicyView[] }
  | { ok: false; issue: string };

/** Parse a policy list without ever coercing a missing rate into zero. */
export function parseTripCompensationPolicyListResponse(
  raw: unknown
): TripCompensationPolicyListParse {
  const parsed = tripCompensationPolicyListResponseSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      issue: first ? `${first.path.join(".") || "response"}: ${first.message}` : "response: invalid",
    };
  }
  return { ok: true, value: parsed.data.policies };
}

const compensationComponentSchema = z.object({
  kind: z.enum(["percentGross", "flatTrip", "flatLoad", "vehicle", "mile", "stop", "manual"]),
  amountCents: centsSchema,
  units: z.number().int().nonnegative().optional(),
  rateCents: centsSchema.optional(),
  percentBps: z.number().int().min(0).max(10_000).optional(),
});

const compensationCalculationSchema = z.object({
  policyId: idSchema.nullable(),
  basis: compensationBasisSchema,
  grossBasisCents: centsSchema,
  driverPayCents: centsSchema,
  // Signed on purpose: contributionCents permits pay to exceed gross.
  contributionCents: z.number().int(),
  components: z.array(compensationComponentSchema).min(1),
});

/**
 * The GET/POST-preview response, validated on ARRIVAL in the browser.
 *
 * A 200 whose money fields are missing or null is deploy skew, not a $0 Trip:
 * `formatUSD(null)` renders "$0.00", so an unvalidated body would paint a
 * fabricated amount (defect class C-5). Unknown keys are tolerated — an
 * additive server field must not blind the panel — but every field the UI
 * renders has to be present and the right shape.
 */
export const tripCompensationPreviewResponseSchema = z.object({
  tripId: idSchema,
  tripNumber: z.string().min(1),
  driverId: idSchema,
  completedAt: timestampSchema,
  policy: policyViewSchema.nullable(),
  calculation: compensationCalculationSchema,
  context: z.object({
    loadCount: z.number().int().nonnegative(),
    vehicleCount: z.number().int().nonnegative(),
    mileageBasisMiles: z.number().int().nonnegative().nullable(),
    stopCount: z.number().int().nonnegative(),
  }),
  loads: z.array(z.object({ loadId: idSchema, allocatedGrossCents: centsSchema })),
  activeCompensation: z
    .object({
      id: idSchema,
      status: z.enum(["Draft", "Confirmed"]),
      driverPayCents: centsSchema,
      confirmedAt: timestampSchema.nullable(),
    })
    .nullable(),
});

export type TripCompensationPreviewParse =
  | { ok: true; value: TripCompensationPreview }
  | { ok: false; issue: string };

/** Parse a compensation response without ever coercing a missing amount. */
export function parseTripCompensationPreviewResponse(
  raw: unknown
): TripCompensationPreviewParse {
  const parsed = tripCompensationPreviewResponseSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      issue: first ? `${first.path.join(".") || "response"}: ${first.message}` : "response: invalid",
    };
  }
  return { ok: true, value: parsed.data };
}

export interface TripCompensationPreview {
  tripId: string;
  tripNumber: string;
  driverId: string;
  completedAt: string;
  policy: TripCompensationPolicyView | null;
  calculation: TripCompensationCalculation;
  context: {
    loadCount: number;
    vehicleCount: number;
    mileageBasisMiles: number | null;
    stopCount: number;
  };
  loads: Array<{ loadId: string; allocatedGrossCents: Cents }>;
  activeCompensation: {
    id: string;
    status: "Draft" | "Confirmed";
    driverPayCents: Cents;
    confirmedAt: string | null;
  } | null;
}
