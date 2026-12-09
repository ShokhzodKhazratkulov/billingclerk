import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: vi.fn(async () => {}) }));
vi.mock("@/lib/customer", () => ({ resolveCustomerId: vi.fn(async () => ({ id: "cus1", status: "Active" })) }));
vi.mock("@/lib/credit-limit-server", () => ({
  evaluateCustomerCreditForLoadTx: vi.fn(async () => null),
}));
vi.mock("@/lib/geocode-load-schedule", () => ({ scheduleLoadLaneResolution: vi.fn() }));
vi.mock("@/lib/mileage/resolve", () => ({ scheduleLoadMilesBackfill: vi.fn() }));
vi.mock("@/lib/mobile/load-assignment-server", () => ({ scheduleNewLoadAssignmentNotification: vi.fn() }));
vi.mock("@/lib/observe", () => ({ observeWarning: vi.fn() }));
vi.mock("@/lib/p6/legacy-sync", () => ({ syncLegacyLoadAggregateTx: vi.fn(async () => ({ orderId: "order1", vehicleCount: 1, hasFinancials: true })) }));
vi.mock("@/lib/trips/ownership", () => ({
  takeLoadOwnerLock: vi.fn(async () => {}),
  readActiveTripOwner: vi.fn(async () => null),
}));

let currentTx: ReturnType<typeof txFor>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { createLoad } from "@/lib/loads/create";
import { scheduleLoadLaneResolution } from "@/lib/geocode-load-schedule";
import { scheduleLoadMilesBackfill } from "@/lib/mileage/resolve";
import { observeWarning } from "@/lib/observe";
import { syncLegacyLoadAggregateTx } from "@/lib/p6/legacy-sync";
import { mintTripLocationReceipt } from "@/lib/trips/location-receipt";

type CreateLoadBody = Parameters<typeof createLoad>[0]["body"];
type CreateLoadActor = Parameters<typeof createLoad>[0]["actor"];

const actor: CreateLoadActor = {
  orgId: "org1",
  role: "admin",
  email: "admin@example.com",
  userId: "user1",
};
const key = "documents/org1/2026/08/ratecon.pdf";
const originalSecret = process.env.BETTER_AUTH_SECRET;

const permanentPickup = {
  name: "Irving, TX",
  address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
  city: "Irving",
  state: "TX",
  postalCode: "75062",
  locationType: "address",
  latitude: 32.84,
  longitude: -96.95,
};
const permanentDelivery = {
  name: "Phoenix, AZ",
  address: "401 East Jefferson Street, Phoenix, Arizona 85004, United States",
  city: "Phoenix",
  state: "AZ",
  postalCode: "85004",
  locationType: "address",
  latitude: 33.445,
  longitude: -112.067,
};

function locationReceipts(options: {
  storage?: "temporary" | "permanent";
  orgId?: string;
  userId?: string;
  now?: Date;
} = {}) {
  const scope = {
    orgId: options.orgId ?? actor.orgId,
    userId: options.userId ?? actor.userId,
    storage: options.storage ?? "permanent",
    now: options.now,
  };
  return {
    pickup: mintTripLocationReceipt({
      ...scope,
      mapboxId: "pickup-address",
      location: permanentPickup,
    }),
    delivery: mintTripLocationReceipt({
      ...scope,
      mapboxId: "delivery-address",
      location: permanentDelivery,
    }),
  };
}

function promotedBody(receipts = locationReceipts()): CreateLoadBody {
  return {
    ...baseBody(),
    origin: permanentPickup.name,
    originAddress: permanentPickup.address,
    destination: permanentDelivery.name,
    destinationAddress: permanentDelivery.address,
    tripLocationReceipts: receipts,
  } as CreateLoadBody;
}

function baseBody(): CreateLoadBody {
  return {
    customerName: "Broker",
    origin: "Dallas, TX",
    destination: "Phoenix, AZ",
    grossRate: 1200,
  } as CreateLoadBody;
}

function txFor(opts: {
  document?: { id?: string; sha256?: string; needsReview: boolean; parsedData: unknown } | null;
} = {}) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "load1",
    driverId: null,
    ...data,
  }));
  return {
    customer: { findUnique: vi.fn(async () => null) },
    driver: { findFirst: vi.fn(async () => null) },
    document: {
      findFirst: vi.fn(async () => opts.document ? {
        id: "doc1",
        sha256: "a".repeat(64),
        ...opts.document,
      } : null),
      updateMany: vi.fn(async () => ({ count: opts.document ? 1 : 0 })),
    },
    load: { create },
  };
}

async function create(body: CreateLoadBody) {
  return createLoad({ actor, body, audit: {} });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.BETTER_AUTH_SECRET = "test-signing-secret-at-least-sixteen";
  currentTx = txFor();
});

afterAll(() => {
  if (originalSecret == null) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = originalSecret;
});

describe("createLoad Trip location continuity", () => {
  it("persists exact permanent Geocoding facts and never re-geocodes their coordinates", async () => {
    const result = await create(promotedBody());

    expect(result.ok).toBe(true);
    expect(currentTx.load.create.mock.calls[0][0].data).toMatchObject({
      origin: permanentPickup.name,
      originAddress: permanentPickup.address,
      originType: permanentPickup.locationType,
      originLat: permanentPickup.latitude,
      originLng: permanentPickup.longitude,
      destination: permanentDelivery.name,
      destinationAddress: permanentDelivery.address,
      destinationType: permanentDelivery.locationType,
      destLat: permanentDelivery.latitude,
      destLng: permanentDelivery.longitude,
    });
    expect(scheduleLoadMilesBackfill).toHaveBeenCalledWith(
      "org1",
      expect.any(String)
    );
    expect(scheduleLoadLaneResolution).not.toHaveBeenCalled();
  });

  it.each([
    ["temporary Search Box facts", () => promotedBody(locationReceipts({ storage: "temporary" }))],
    ["cross-org receipts", () => promotedBody(locationReceipts({ orgId: "org-other" }))],
    ["cross-user receipts", () => promotedBody(locationReceipts({ userId: "user-other" }))],
    ["expired receipts", () => promotedBody(locationReceipts({ now: new Date(Date.now() - 3_600_000) }))],
    ["edited route text", () => ({ ...promotedBody(), origin: "Dispatcher edit" }) as CreateLoadBody],
    ["tampered receipt", () => {
      const receipts = locationReceipts();
      return promotedBody({ ...receipts, pickup: `${receipts.pickup}x` });
    }],
  ])("rejects %s before any durable create", async (_label, body) => {
    const result = await create(body());
    expect(result).toEqual({ ok: false, reason: "TRIP_LOCATION_RECEIPT_INVALID" });
    expect(currentTx.load.create).not.toHaveBeenCalled();
    expect(scheduleLoadLaneResolution).not.toHaveBeenCalled();
    expect(scheduleLoadMilesBackfill).not.toHaveBeenCalled();
  });

  it("keeps an intentionally edited promotion on the ordinary create/geocode path once the UI drops both receipts", async () => {
    const result = await create({
      ...promotedBody(),
      origin: "Dispatcher edit",
      tripLocationReceipts: undefined,
    } as CreateLoadBody);

    expect(result.ok).toBe(true);
    expect(currentTx.load.create.mock.calls[0][0].data).toMatchObject({
      origin: "Dispatcher edit",
    });
    expect(currentTx.load.create.mock.calls[0][0].data).not.toHaveProperty("originLat");
    expect(scheduleLoadLaneResolution).toHaveBeenCalledWith(
      "org1",
      expect.any(String)
    );
    expect(scheduleLoadMilesBackfill).not.toHaveBeenCalled();
  });
});

describe("createLoad sourceDocumentKey multi-vehicle contract", () => {
  it("rejects a missing or already-claimed Document instead of bypassing source validation", async () => {
    currentTx = txFor({ document: null });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
    } as CreateLoadBody);

    expect(result).toEqual({ ok: false, reason: "SOURCE_DOCUMENT_UNAVAILABLE" });
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("rejects a stale legacy-flat payload when the scoped Document parsed multiple vehicle details", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: {
          vehicles: [
            { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
            { vehicleInfo: "2025 Ford F-150", vin: "1FTFW1E50PFA00002" },
          ],
        },
      },
    });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      vehicleCount: 2,
      vehicleInfo: "2024 Toyota Camry",
      vin: "1HGCM82633A004352",
    } as CreateLoadBody);

    expect(result).toEqual({ ok: false, reason: "SOURCE_DOCUMENT_VEHICLE_MISMATCH" });
    expect(currentTx.load.create).not.toHaveBeenCalled();
    expect(observeWarning).toHaveBeenCalledWith(
      "loads.create.ratecon_multi_vehicle_payload_mismatch",
      expect.objectContaining({
        scope: "loads.create.rateconContract",
        extra: expect.objectContaining({
          orgId: "org1",
          sourceDocumentId: "doc1",
          parsedDetailCount: 2,
          payloadDetailCount: 1,
          hasVersionedArray: false,
        }),
      })
    );
  });

  it("accepts a document-linked payload that carries every parsed vehicle row", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: {
          vehicles: [
            { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
            { vehicleInfo: "2025 Ford F-150", vin: "1FTFW1E50PFA00002" },
          ],
        },
      },
    });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      vehicleCount: 1,
      declaredVehicleCount: 2,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", rawVin: "1HGCM82633A004352" },
        { vehicleInfo: "2025 Ford F-150", rawVin: "1FTFW1E50PFA00002" },
      ],
    } as CreateLoadBody);

    expect(result.ok).toBe(true);
    expect(currentTx.load.create.mock.calls[0][0].data).toMatchObject({ vehicleCount: 2 });
    const createdId = currentTx.load.create.mock.calls[0][0].data.id;
    expect(createdId).toEqual(expect.any(String));
    expect(syncLegacyLoadAggregateTx).toHaveBeenCalledWith(
      currentTx,
      "org1",
      createdId,
      expect.objectContaining({
        vehicles: expect.arrayContaining([
          expect.objectContaining({ position: 1, rawVin: "1HGCM82633A004352" }),
          expect.objectContaining({ position: 2, rawVin: "1FTFW1E50PFA00002" }),
        ]),
      })
    );
  });

  it.each([undefined, "b".repeat(64)])(
    "binds contentHash to the server Document receipt instead of client value %s",
    async (contentHash) => {
      currentTx = txFor({
        document: {
          sha256: "a".repeat(64),
          needsReview: false,
          parsedData: { vehicles: [{ vehicleInfo: "2024 Toyota Camry" }] },
        },
      });
      const result = await create({
        ...baseBody(),
        sourceDocumentKey: key,
        contentHash,
        vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
      } as CreateLoadBody);

      expect(result.ok).toBe(true);
      expect(currentTx.load.create.mock.calls[0][0].data.contentHash).toBe("a".repeat(64));
    }
  );

  it("rolls back when the source Document link loses a concurrent claim", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: { vehicles: [{ vehicleInfo: "2024 Toyota Camry" }] },
      },
    });
    currentTx.document.updateMany.mockResolvedValueOnce({ count: 0 });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
    } as CreateLoadBody);

    expect(result).toEqual({ ok: false, reason: "SOURCE_DOCUMENT_UNAVAILABLE" });
  });

  it("rejects an explicit versioned array with fewer rows without a reviewed removal reason", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: {
          vehicles: [
            { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
            { vehicleInfo: "2025 Ford F-150", vin: "1FTFW1E50PFA00002" },
            { vehicleInfo: "False duplicate row", vin: "1FTFW1E50PFA00002" },
          ],
        },
      },
    });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      declaredVehicleCount: 2,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", rawVin: "1HGCM82633A004352" },
        { vehicleInfo: "2025 Ford F-150", rawVin: "1FTFW1E50PFA00002" },
      ],
    } as CreateLoadBody);

    expect(result).toEqual({ ok: false, reason: "SOURCE_DOCUMENT_VEHICLE_MISMATCH" });
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("accepts a reviewed intentional removal with a bounded reason", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: {
          declaredVehicleCount: 2,
          vehicles: [
            { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
            { vehicleInfo: "False duplicate", vin: "1HGCM82633A004352" },
          ],
        },
      },
    });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      declaredVehicleCount: 1,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", rawVin: "1HGCM82633A004352" },
      ],
      vehicleRemovalReason: "Operator reviewed duplicate row",
    } as CreateLoadBody);

    expect(result.ok).toBe(true);
    expect(currentTx.load.create.mock.calls[0][0].data).toMatchObject({
      vehicleCount: 1,
      needsReview: true,
    });
  });

  it("rejects a one-row payload when the rate con declares two units", async () => {
    currentTx = txFor({
      document: {
        needsReview: false,
        parsedData: {
          declaredVehicleCount: 2,
          vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
        },
      },
    });
    const result = await create({
      ...baseBody(),
      sourceDocumentKey: key,
      declaredVehicleCount: 1,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
    } as CreateLoadBody);
    expect(result).toEqual({ ok: false, reason: "SOURCE_DOCUMENT_VEHICLE_MISMATCH" });
  });

  it("preserves legacy flat compatibility for truly manual multi-count payloads", async () => {
    const result = await create({
      ...baseBody(),
      vehicleCount: 3,
      vehicleInfo: "2024 Toyota Camry",
      vin: "1HGCM82633A004352",
    } as CreateLoadBody);

    expect(result.ok).toBe(true);
    expect(currentTx.document.findFirst).not.toHaveBeenCalled();
    expect(currentTx.load.create.mock.calls[0][0].data).toMatchObject({ vehicleCount: 3 });
    const createdId = currentTx.load.create.mock.calls[0][0].data.id;
    expect(createdId).toEqual(expect.any(String));
    expect(syncLegacyLoadAggregateTx).toHaveBeenCalledWith(
      currentTx,
      "org1",
      createdId,
      expect.objectContaining({
        vehicles: [
          expect.objectContaining({ source: "legacy-flat", rawVin: "1HGCM82633A004352" }),
          expect.objectContaining({ source: "legacy-count-placeholder" }),
          expect.objectContaining({ source: "legacy-count-placeholder" }),
        ],
      })
    );
  });
});


it("persists explicit COP cents, payer and instrument on the canonical Load", async () => {
  currentTx = txFor();
  const result = await create({ ...baseBody(), paymentMethod: "COP", collectionAmountCents: 30000, collectionPayer: "Pickup contact", collectionInstrument: "cash" });
  expect(result.ok).toBe(true);
  expect(currentTx.load.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ paymentMethod: "COP", collectionAmountCents: 30000, collectionPayer: "Pickup contact", collectionInstrument: "cash" }) }));
});
it("rejects missing COP due even when an internal caller bypasses the HTTP schema", async () => {
  currentTx = txFor();
  expect(await create({ ...baseBody(), paymentMethod: "COP" })).toEqual({ ok: false, reason: "COLLECTION_AMOUNT_REQUIRED" });
  expect(currentTx.load.create).not.toHaveBeenCalled();
});
