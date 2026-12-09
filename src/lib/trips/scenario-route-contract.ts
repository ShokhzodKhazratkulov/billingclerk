/** Client-safe contracts for paid, request-scoped Trip scenario routing. */
import { z } from "zod";
import type { Cents } from "@/lib/money";
import type {
  RoutableTripRoutePoint,
  TripRouteLeg,
  TripRouteMetrics,
  TripRouteMissingPoint,
  TripRoutePoint,
} from "./route-plan";
import {
  tripScenarioPreviewSchema,
  type TripScenarioPayStatus,
} from "./scenario-contract";
import type {
  CapacityAnalysis,
  TripCompensationPolicyInput,
} from "./types";

export const tripScenarioRouteSchema = z
  .object({
    scenarioFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    scenario: tripScenarioPreviewSchema,
  })
  .strict();

export type TripScenarioRouteInput = z.infer<typeof tripScenarioRouteSchema>;

export type TripScenarioRouteScope = "scenario" | "booked_baseline";
export type TripScenarioCapacityUnavailableReason =
  | "nominal_capacity_missing"
  | "capacity_exceeded"
  | "capacity_plan_invalid"
  | "route_incomplete"
  | "zero_distance";
export type TripScenarioYieldUnavailableReason =
  | "route_incomplete"
  | "gross_incomplete"
  | "zero_distance";
export type TripScenarioContributionUnavailableReason =
  | "route_incomplete"
  | "zero_distance"
  | Exclude<TripScenarioPayStatus, "ready">;

export interface TripScenarioRoutedEconomics {
  grossCents: Cents | null;
  projectedDriverPayCents: Cents | null;
  projectedContributionCents: Cents | null;
  grossPerMileCents: Cents | null;
  contributionPerMileCents: Cents | null;
  payBasis: TripCompensationPolicyInput["basis"] | null;
  payStatus: TripScenarioPayStatus;
  grossPerMileUnavailableReason: TripScenarioYieldUnavailableReason | null;
  contributionPerMileUnavailableReason:
    | TripScenarioContributionUnavailableReason
    | null;
}

export interface TripScenarioRouteCapacity {
  analysis: CapacityAnalysis;
  utilizationUnavailableReason: TripScenarioCapacityUnavailableReason | null;
}

export interface TripScenarioRouteReady {
  status: "ready";
  scope: TripScenarioRouteScope;
  provider: "mapbox";
  profile: "mapbox/driving";
  points: RoutableTripRoutePoint[];
  missingPoints: [];
  legs: TripRouteLeg[];
  metrics: TripRouteMetrics;
  capacity: TripScenarioRouteCapacity;
  economics: TripScenarioRoutedEconomics;
}

export interface TripScenarioRouteIncomplete {
  status: "incomplete";
  scope: TripScenarioRouteScope;
  points: TripRoutePoint[];
  missingPoints: TripRouteMissingPoint[];
  reason: "coordinates_missing" | "not_enough_points";
  metrics: null;
  capacity: TripScenarioRouteCapacity;
  economics: TripScenarioRoutedEconomics;
}

export type TripScenarioRouteResult =
  | TripScenarioRouteReady
  | TripScenarioRouteIncomplete;

export type TripScenarioBaselineReason =
  | "no_booked_loads"
  | "no_speculative_candidates"
  | "scenario_route_incomplete"
  | "baseline_route_incomplete";

export interface TripScenarioRouteDelta {
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  capacityUtilizationBps: number | null;
  capacityUnavailableReason: TripScenarioCapacityUnavailableReason | null;
  grossCents: Cents | null;
  grossUnavailableReason: "gross_incomplete" | null;
  projectedDriverPayCents: Cents | null;
  driverPayUnavailableReason: Exclude<TripScenarioPayStatus, "ready"> | null;
  projectedContributionCents: Cents | null;
  contributionUnavailableReason: Exclude<TripScenarioPayStatus, "ready"> | null;
  grossPerMileCents: Cents | null;
  grossPerMileUnavailableReason: TripScenarioYieldUnavailableReason | null;
  contributionPerMileCents: Cents | null;
  contributionPerMileUnavailableReason:
    | TripScenarioContributionUnavailableReason
    | null;
}

export interface TripScenarioRouteResponse {
  scenarioFingerprint: string;
  generatedAt: string;
  map: {
    publicToken: string | null;
    styleUrl: "mapbox://styles/mapbox/streets-v12";
  };
  scenario: TripScenarioRouteResult;
  baseline: TripScenarioRouteResult | null;
  baselineReason: TripScenarioBaselineReason | null;
  delta: TripScenarioRouteDelta | null;
}
