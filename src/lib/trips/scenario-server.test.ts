import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

vi.mock("server-only", () => ({}));

import type { TripScenarioPreviewInput } from "./scenario-contract";
import {
  mintTripLocationReceipt,
  TRIP_LOCATION_RECEIPT_TTL_MS,
} from "./location-receipt";
import {
  previewTripScenario,
  TripScenarioSourceError,
} from "./scenario-server";

const originalMapboxToken = process.env.MAPBOX_TOKEN;
const originalPublicToken = process.env.MAPBOX_PUBLIC_TOKEN;
const originalSigningSecret = process.env.BETTER_AUTH_SECRET;
const NOW = new Date("2026-08-23T12:00:00.000Z");
const USER_ID = "user-a";

const DAY_ROW = {
  id: "load-1",
  loadNumber: "L-100",
  customerName: "Acme Auto",
  origin: "Detroit, MI",
  originAddress: "100 River Rd",
  originType: "Auction",
  originLat: 42.3314,
  originLng: -83.0458,
  destination: "Columbus, OH",
  destinationAddress: "200 Broad St",
  destinationType: "Dealer",
  destLat: 39.9612,
  destLng: -82.9988,
  status: "Pending",
  vehicleCount: 1,
  boardPosition: 1,
  driverId: "driver-1",
  orderId: "order-1",
  settledOnSettlementId: null,
  compensation: { allocatedGrossCents: 100_000, allocationStatus: "Confirmed" },
  driverWorkflow: null,
  tripLoads: [],
  assignedVehicles: [{ id: "vehicle-1", movements: [] }],
};

const REVISION_ROW = {
  id: "load-1",
  updatedAt: new Date("2026-08-23T11:02:00.000Z"),
  compensation: { updatedAt: new Date("2026-08-23T11:01:00.000Z") },
  driverWorkflow: null,
  assignedVehicles: [{
    id: "vehicle-1",
    updatedAt: new Date("2026-08-23T11:00:00.000Z"),
  }],
};

let INPUT: TripScenarioPreviewInput;

function signedLocation(input: {
  mapboxId: string;
  name: string;
  latitude: number;
  longitude: number;
  storage?: "temporary" | "permanent";
  now?: Date;
}) {
  const location = {
    name: input.name,
    address: null,
    city: null,
    state: null,
    postalCode: null,
    locationType: null,
    latitude: input.latitude,
    longitude: input.longitude,
  };
  const storage = input.storage ?? "temporary";
  return {
    name: location.name,
    address: location.address,
    locationType: location.locationType,
    latitude: location.latitude,
    longitude: location.longitude,
    storage,
    receipt: mintTripLocationReceipt({
      orgId: "org-a",
      userId: USER_ID,
      mapboxId: input.mapboxId,
      storage,
      location,
      now: input.now ?? NOW,
    }),
  };
}

interface FakeOptions {
  dayRows?: readonly typeof DAY_ROW[];
  revisionRows?: readonly typeof REVISION_ROW[];
  trailerStatus?: string | null;
}

function fakeTx(options: FakeOptions = {}): Prisma.TransactionClient {
  const dayRows = options.dayRows ?? [DAY_ROW];
  const revisionRows = options.revisionRows ?? [REVISION_ROW];
  const loadFindMany = vi.fn(async (query: object) => {
    const select = (query as { select?: { updatedAt?: boolean } }).select;
    return select?.updatedAt ? revisionRows : dayRows;
  });
  return {
    driver: {
      findFirst: vi.fn().mockResolvedValue({
        id: "driver-1",
        name: "Dana Driver",
        status: "Active",
        availabilityStatus: "Available",
        updatedAt: new Date("2026-08-23T10:00:00.000Z"),
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    load: { findMany: loadFindMany },
    settlementLine: { findMany: vi.fn().mockResolvedValue([]) },
    truck: {
      findFirst: vi.fn().mockResolvedValue({
        id: "truck-1",
        status: "Active",
        updatedAt: new Date("2026-08-23T10:01:00.000Z"),
      }),
    },
    trailer: {
      findFirst: vi.fn().mockResolvedValue(
        options.trailerStatus === null
          ? null
          : {
              id: "trailer-1",
              status: options.trailerStatus ?? "Active",
              nominalVehicleCapacity: 2,
              updatedAt: new Date("2026-08-23T10:02:00.000Z"),
            }
      ),
    },
    orgConfig: { findMany: vi.fn().mockResolvedValue([]) },
    trip: { findMany: vi.fn().mockResolvedValue([]) },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  process.env.MAPBOX_TOKEN = "sk.server-only";
  process.env.MAPBOX_PUBLIC_TOKEN = "pk.browser-safe";
  process.env.BETTER_AUTH_SECRET = "test-signing-secret-at-least-sixteen";
  INPUT = {
    driverId: "driver-1",
    pickupDate: "2026-08-24",
    truckId: "truck-1",
    trailerId: "trailer-1",
    loadIds: ["load-1"],
    candidates: [{
      candidateId: "00000000-0000-4000-8000-000000000001",
      label: "Board lead",
      pickup: signedLocation({
        mapboxId: "pickup-1",
        name: "Cleveland, OH",
        latitude: 41.4993,
        longitude: -81.6944,
      }),
      delivery: signedLocation({
        mapboxId: "delivery-1",
        name: "Pittsburgh, PA",
        latitude: 40.4406,
        longitude: -79.9959,
      }),
      vehicleCount: 2,
      provisionalGrossCents: 50_000,
    }],
  };
});

afterEach(() => {
  if (originalMapboxToken == null) delete process.env.MAPBOX_TOKEN;
  else process.env.MAPBOX_TOKEN = originalMapboxToken;
  if (originalPublicToken == null) delete process.env.MAPBOX_PUBLIC_TOKEN;
  else process.env.MAPBOX_PUBLIC_TOKEN = originalPublicToken;
  if (originalSigningSecret == null) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = originalSigningSecret;
});

describe("previewTripScenario", () => {
  it("previews selected tenant freight plus bounded ephemeral candidates", async () => {
    const preview = await previewTripScenario(
      fakeTx(),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    );

    expect(preview).toMatchObject({
      generatedAt: "2026-08-23T12:00:00.000Z",
      map: {
        publicToken: "pk.browser-safe",
        styleUrl: "mapbox://styles/mapbox/streets-v12",
      },
      driver: { id: "driver-1", name: "Dana Driver" },
      resources: { truckId: "truck-1", trailerId: "trailer-1" },
      bookedLoads: [{
        id: "load-1",
        grossCents: 100_000,
        billingHref: "/billing?load=load-1",
      }],
      economics: {
        bookedGrossCents: 100_000,
        speculativeGrossCents: 50_000,
        grossCents: 150_000,
        payStatus: "driver_pay_disabled",
      },
      persistence: {
        bookedLoadIds: ["load-1"],
        candidatesAreEphemeral: true,
      },
    });
    expect(preview.scenarioFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.candidates).toEqual(INPUT.candidates);
    expect(preview.sourceRevisions.loads).toEqual([{
      id: "load-1",
      updatedAt: "2026-08-23T11:02:00.000Z",
      compensationUpdatedAt: "2026-08-23T11:01:00.000Z",
      workflowUpdatedAt: null,
      vehicles: [{ id: "vehicle-1", updatedAt: "2026-08-23T11:00:00.000Z" }],
    }]);
  });

  it("previews candidate-only freight with an empty non-authorizing booked baseline", async () => {
    const candidateOnly = { ...INPUT, loadIds: [] };
    const preview = await previewTripScenario(
      fakeTx({ dayRows: [], revisionRows: [] }),
      "org-a",
      candidateOnly,
      { userId: USER_ID, now: NOW }
    );

    expect(preview.plan).toMatchObject({
      bookedLoadCount: 0,
      candidateCount: 1,
      vehicleCount: 2,
      capacity: { activeMovementCount: 2, peakOnboard: 2, capacityStatus: "within" },
    });
    expect(preview.bookedCommit.capacity).toMatchObject({
      activeMovementCount: 0,
      peakOnboard: 0,
      finalOnboard: 0,
      capacityStatus: "within",
    });
    expect(preview.sourceRevisions.loads).toEqual([]);
    expect(preview.persistence).toEqual({
      bookedLoadIds: [],
      candidatesAreEphemeral: true,
    });
  });

  it("never exposes a secret Mapbox token", async () => {
    delete process.env.MAPBOX_PUBLIC_TOKEN;
    const preview = await previewTripScenario(
      fakeTx(),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    );
    expect(preview.map.publicToken).toBeNull();
  });

  it("keeps the fingerprint stable across render time but changes on source facts", async () => {
    const first = await previewTripScenario(
      fakeTx(),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    );
    const later = await previewTripScenario(
      fakeTx(),
      "org-a",
      INPUT,
      { userId: USER_ID, now: new Date("2026-08-23T12:05:00.000Z") }
    );
    const changed = await previewTripScenario(
      fakeTx(),
      "org-a",
      {
        ...INPUT,
        candidates: [{ ...INPUT.candidates[0], provisionalGrossCents: 50_001 }],
      },
      { userId: USER_ID, now: NOW }
    );

    expect(later.scenarioFingerprint).toBe(first.scenarioFingerprint);
    expect(changed.scenarioFingerprint).not.toBe(first.scenarioFingerprint);
    expect(changed.bookedCommitFingerprint).toBe(first.bookedCommitFingerprint);
  });

  it("keeps candidate presence and later receipt expiry outside booked commit authority", async () => {
    const withCandidate = await previewTripScenario(
      fakeTx(),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    );
    const bookedOnlyAfterExpiry = await previewTripScenario(
      fakeTx(),
      "org-a",
      { ...INPUT, candidates: [] },
      {
        userId: USER_ID,
        now: new Date(NOW.getTime() + TRIP_LOCATION_RECEIPT_TTL_MS + 1),
      }
    );

    expect(withCandidate.scenarioFingerprint)
      .not.toBe(bookedOnlyAfterExpiry.scenarioFingerprint);
    expect(withCandidate.bookedCommitFingerprint)
      .toBe(bookedOnlyAfterExpiry.bookedCommitFingerprint);
    expect(withCandidate.bookedCommit.capacity.capacityStatus).toBe("within");
    expect(withCandidate.plan.capacity.capacityStatus).toBe("exceeded");
  });

  it("rejects edited, cross-user, and expired candidate location authority", async () => {
    const edited = {
      ...INPUT,
      candidates: [{
        ...INPUT.candidates[0],
        pickup: { ...INPUT.candidates[0]!.pickup, longitude: -80 },
      }],
    };
    await expect(previewTripScenario(fakeTx(), "org-a", edited, {
      userId: USER_ID,
      now: NOW,
    })).rejects.toMatchObject({ code: "candidate_location_invalid" });
    await expect(previewTripScenario(fakeTx(), "org-a", INPUT, {
      userId: "user-other",
      now: NOW,
    })).rejects.toMatchObject({ code: "candidate_location_invalid" });
    await expect(previewTripScenario(fakeTx(), "org-a", INPUT, {
      userId: USER_ID,
      now: new Date(NOW.getTime() + TRIP_LOCATION_RECEIPT_TTL_MS),
    })).rejects.toMatchObject({ code: "candidate_location_invalid" });
  });

  it("changes booked commit authority when booked source facts drift", async () => {
    const first = await previewTripScenario(fakeTx(), "org-a", INPUT, {
      userId: USER_ID,
      now: NOW,
    });
    const changed = await previewTripScenario(fakeTx({
      dayRows: [{ ...DAY_ROW, origin: "Changed booked origin" }],
    }), "org-a", INPUT, { userId: USER_ID, now: NOW });
    expect(changed.bookedCommitFingerprint).not.toBe(first.bookedCommitFingerprint);
  });

  it("fails closed when a selected load is not in the exact driver-day scope", async () => {
    await expect(previewTripScenario(
      fakeTx({ dayRows: [] }),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    ))
      .rejects.toMatchObject({
        name: "TripScenarioSourceError",
        code: "selected_load_invalid",
      } satisfies Partial<TripScenarioSourceError>);
  });

  it("fails closed when an asset is absent from the tenant-scoped active query", async () => {
    await expect(previewTripScenario(
      fakeTx({ trailerStatus: null }),
      "org-a",
      INPUT,
      { userId: USER_ID, now: NOW }
    )).rejects.toMatchObject({
      name: "TripScenarioSourceError",
      code: "trailer_unavailable",
    } satisfies Partial<TripScenarioSourceError>);
  });
});
