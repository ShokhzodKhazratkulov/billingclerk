import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  RoutableTripRoutePoint,
  TripRouteLeg,
  TripRouteReady,
} from "@/lib/trips/route-plan";
import type { CapacityAnalysis, TripStopSummary } from "@/lib/trips/types";
import { TripCapacityDecision } from "./trip-capacity-decision";
import { TRIP_CAPACITY_STATUS_NOTICE } from "./trip-capacity-contract";

function point(id: string, label: string, sequence: number): RoutableTripRoutePoint {
  return {
    id,
    kind: "stop",
    sequence,
    label,
    address: null,
    purpose: null,
    latitude: 32 + sequence,
    longitude: -96 - sequence,
    loadIds: [],
  };
}

function plan(unknown = false): TripRouteReady {
  const origin = point("origin", "Dallas yard", 1);
  const pickup = point("pickup", "Austin pickup", 2);
  const delivery = point("delivery", "Houston delivery", 3);
  const legs: TripRouteLeg[] = [
    {
      index: 0,
      kind: "inter-stop",
      from: origin,
      to: pickup,
      distanceMeters: 100_000,
      durationSeconds: 3_600,
      geometry: [],
      onboardUnits: 0,
      loadState: "empty",
    },
    {
      index: 1,
      kind: "inter-stop",
      from: pickup,
      to: delivery,
      distanceMeters: 200_000,
      durationSeconds: 5_400,
      geometry: [],
      onboardUnits: unknown ? null : 2,
      loadState: unknown ? "unknown" : "loaded",
    },
  ];
  return {
    status: "ready",
    tripId: "trip-1",
    tripVersion: 1,
    sourceFingerprint: "route-v1",
    provider: "mapbox",
    profile: "mapbox/driving",
    generatedAt: "2026-08-24T12:00:00.000Z",
    points: [origin, pickup, delivery],
    missingPoints: [],
    legs,
    metrics: {
      totalDistanceMeters: 300_000,
      totalMiles: 186,
      totalDurationSeconds: 9_000,
      deadheadDistanceMeters: unknown ? null : 100_000,
      loadedDistanceMeters: unknown ? null : 200_000,
      emptySlotMeterUnits: unknown ? null : 1_609_344,
      capacityUtilizationBps: unknown ? null : 4_444,
      nominalCapacity: 3,
    },
    economics: {
      grossCents: null,
      projectedDriverPayCents: null,
      projectedContributionCents: null,
      grossPerMileCents: null,
      contributionPerMileCents: null,
      payBasis: null,
      unavailableReason: null,
    },
    map: {
      publicToken: null,
      styleUrl: "mapbox://styles/mapbox/streets-v12",
    },
  };
}

function render(planValue: TripRouteReady): string {
  return renderToStaticMarkup(
    React.createElement(TripCapacityDecision, { plan: planValue })
  );
}

function renderFallback(): string {
  return renderToStaticMarkup(
    React.createElement(TripCapacityDecision, {
      capacity: {
        timeline: [
          {
            stopId: "pickup",
            sequence: 1,
            pickedUpUnits: 3,
            deliveredUnits: 0,
            onboardAfter: 3,
            exceedsNominalCapacity: false,
          },
          {
            stopId: "delivery",
            sequence: 2,
            pickedUpUnits: 0,
            deliveredUnits: 3,
            onboardAfter: 0,
            exceedsNominalCapacity: false,
          },
        ],
        activeMovementCount: 3,
        peakOnboard: 3,
        finalOnboard: 0,
        nominalCapacity: 5,
        capacityStatus: "within",
        issues: [],
      },
      stops: [
        {
          id: "pickup",
          sequence: 1,
          name: "Dallas auction",
          city: "Dallas",
          state: "TX",
          purpose: "Pickup",
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
        {
          id: "delivery",
          sequence: 2,
          name: "South Austin",
          city: "Austin",
          state: "TX",
          purpose: "Delivery",
          status: "Planned",
          appointmentStartAt: null,
          appointmentEndAt: null,
          plannedArrivalAt: null,
          actualArrivalAt: null,
          actualDepartureAt: null,
        },
      ],
    })
  );
}

describe("TripCapacityDecision", () => {
  it("renders a one-glance summary and proportional spot bars at phone-safe widths", () => {
    const html = render(plan());

    expect(html).toContain('aria-label="Trailer capacity decision"');
    expect(html).toContain("2 of 3 spots used at peak");
    expect(html).toContain("Peak used");
    expect(html).toContain("Open at peak");
    expect(html).toContain("Route use");
    expect(html).toContain("Empty exposure");
    expect(html).toContain("44%");
    expect(html).toContain("1,000 slot-mi");
    expect(html).toContain("grid-cols-2");
    expect(html).toContain("sm:grid-cols-4");
    expect(html).toContain("px-3");
    expect(html).toContain("sm:px-5");
    expect(html).toContain("width:33.33333333333333%");
    expect(html).toContain("width:66.66666666666666%");
  });

  it("makes state semantics and detail available without hover, color, or motion", () => {
    const html = render(plan());

    expect(html).toContain("Loaded</strong> · occupied");
    expect(html).toContain("Empty</strong> · open");
    expect(html).toContain("Unknown</strong> · movement coverage missing");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Trailer spot 1.');
    expect(html).toContain('data-capacity-state="loaded"');
    expect(html).toContain('data-capacity-state="empty"');
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toContain("min-h-11");
    expect(html).toContain("focus-visible:ring-3");
    expect(html).not.toContain("animate-");
    expect(html).not.toContain("transition-");
  });

  it("names incomplete coverage and never paints it as zero use or exposure", () => {
    const html = render(plan(true));

    expect(html).toContain("Movement coverage needs attention");
    expect(html).toContain('data-capacity-state="unknown"');
    expect(html).toContain("Movement coverage missing");
    expect(html).toContain("Not measured");
    expect(html).not.toContain(">0%<");
    expect(html).not.toContain(">0 slot-mi<");
  });

  it("keeps exact peak and open spots visible when road routing is unavailable", () => {
    const html = renderFallback();

    expect(html).toContain("3 of 5 spots used at peak");
    expect(html).toContain("Road miles are unavailable, so segments follow stop order.");
    expect(html).toContain("Busiest stop-to-stop leg");
    expect(html).toContain("Read capacity by stop sequence");
    expect(html).toContain("Road miles unavailable");
    expect(html).toContain("Needs routed miles");
    expect(html).not.toContain("Across every road leg");
  });
});

/** Visible text only — an empty string here means the user sees nothing. */
function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function stop(id: string, name: string, sequence: number): TripStopSummary {
  return {
    id,
    sequence,
    name,
    city: null,
    state: null,
    purpose: null,
    status: "Planned",
    appointmentStartAt: null,
    appointmentEndAt: null,
    plannedArrivalAt: null,
    actualArrivalAt: null,
    actualDepartureAt: null,
  };
}

function analysis(overrides: Partial<CapacityAnalysis> = {}): CapacityAnalysis {
  return {
    timeline: [],
    activeMovementCount: 0,
    peakOnboard: 0,
    finalOnboard: 0,
    nominalCapacity: null,
    capacityStatus: "skipped",
    issues: [],
    ...overrides,
  };
}

describe("TripCapacityDecision — no capacity outcome may render as nothing", () => {
  it("explains a Trip with no trailer assigned instead of rendering blank", () => {
    const trailerless = plan();
    trailerless.metrics = { ...trailerless.metrics, nominalCapacity: null };

    const html = render(trailerless);

    expect(html).not.toBe("");
    expect(html).toContain('aria-label="Trailer capacity decision"');
    expect(visibleText(html)).toContain(TRIP_CAPACITY_STATUS_NOTICE.skipped.headline);
    expect(visibleText(html)).toContain("Assign a trailer");
  });

  it("explains a routed plan with no measured distance instead of rendering blank", () => {
    const stationary = plan();
    stationary.metrics = { ...stationary.metrics, totalDistanceMeters: 0 };

    const html = render(stationary);

    expect(visibleText(html)).toContain("no measured distance");
  });

  it("explains an unusable trailer rating instead of rendering blank", () => {
    const unrated = plan();
    unrated.metrics = { ...unrated.metrics, nominalCapacity: 0 };

    const html = render(unrated);

    expect(visibleText(html)).toContain(TRIP_CAPACITY_STATUS_NOTICE.invalid.headline);
  });

  it.each([
    ["skipped", analysis()],
    ["within", analysis({ nominalCapacity: 4, capacityStatus: "within" })],
    ["exceeded", analysis({ nominalCapacity: 4, capacityStatus: "exceeded" })],
    ["invalid", analysis({ nominalCapacity: 4, capacityStatus: "invalid" })],
  ] as const)(
    "renders explicit text for the %s analysis outcome with too few stops",
    (status, capacity) => {
      const html = renderToStaticMarkup(
        React.createElement(TripCapacityDecision, {
          capacity,
          stops: [stop("only", "Dallas auction", 1)],
        })
      );

      expect(visibleText(html).length).toBeGreaterThan(0);
      expect(visibleText(html)).toContain("Trailer capacity");
      expect(visibleText(html)).toContain(
        TRIP_CAPACITY_STATUS_NOTICE[capacity.nominalCapacity == null ? "skipped" : status].headline
      );
    }
  );
});
