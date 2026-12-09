import { beforeEach, describe, expect, it, vi } from "vitest";

const logAction = vi.fn();
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import { readCodPrompt, reportCodCollection } from "./cod-server";
import type { MobileContext } from "./context";

const actor = {
  userId: "user-driver",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
} as unknown as MobileContext;
const now = new Date("2026-07-30T12:00:00.000Z");
const tripScope = {
  tripId: "trip-1",
  stopId: "stop-delivery",
  movementId: "movement-1",
};
const input = {
  requestId: "req-abcdefgh",
  amountCents: 150_000,
  outcome: "full" as const,
  collectedOn: "2026-07-29",
};

function load(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    loadNumber: "L-1001",
    paymentMethod: "COD",
    driverId: "driver-1",
    customer: { name: "Acme" },
    financials: { grossRate: 150_000, driverPay: 120_000, netProfit: 30_000 },
    compensation: null,
    codCollection: null,
    tripLoads: [{ tripId: "trip-1" }],
    ...overrides,
  };
}

function movement(overrides: Record<string, unknown> = {}) {
  return {
    status: "PickedUp",
    deliveryStopId: "stop-delivery",
    trip: {
      driverId: "driver-1",
      status: "InProgress",
      movements: [
        { id: "movement-1", loadId: "load-1", status: "PickedUp" },
      ],
    },
    tripLoad: { tripId: "trip-1", removedAt: null },
    deliveryStop: { status: "Working" },
    ...overrides,
  };
}

function collection(overrides: Record<string, unknown> = {}) {
  return {
    loadId: "load-1",
    driverId: "driver-1",
    amountCents: 150_000,
    outcome: "full",
    note: null,
    collectedOn: new Date("2026-07-29T00:00:00.000Z"),
    reportedAt: now,
    acknowledgedAt: null,
    requestId: input.requestId,
    load: { loadNumber: "L-1001" },
    ...tripScope,
    ...overrides,
  };
}

function ledger(scope = tripScope) {
  return {
    loadId: "load-1",
    command: "cod-report",
    amountCents: 150_000,
    resultJson: JSON.stringify({
      loadId: "load-1",
      loadNumber: "L-1001",
      driverId: "driver-1",
      amountCents: 150_000,
      outcome: "full",
      note: null,
      collectedOn: "2026-07-29",
      reportedAt: now.toISOString(),
      acknowledged: false,
      tripScope: scope,
    }),
  };
}

function tx(options: { movement?: unknown; ledger?: unknown; load?: unknown }) {
  const row = options.load === undefined ? load() : options.load;
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([{ id: "load-1" }]),
    load: { findFirst: vi.fn().mockResolvedValue(row) },
    orgConfig: {
      findMany: vi.fn().mockResolvedValue([
        { key: "trips.enabled", value: "true" },
      ]),
    },
    vehicleMovement: {
      findFirst: vi.fn().mockResolvedValue(options.movement ?? null),
    },
    mobileFinanceCommand: {
      findFirst: vi.fn().mockResolvedValue(options.ledger ?? null),
      create: vi.fn().mockResolvedValue({ id: "ledger-1" }),
    },
    codCollection: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) =>
        Promise.resolve(collection({ ...data, load: { loadNumber: "L-1001" } }))
      ),
      update: vi.fn(),
    },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("Trip-scoped COD authority", () => {
  it("persists exact final-movement scope in evidence, ledger, and audit", async () => {
    const db = tx({ movement: movement() });
    const result = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      db as never,
      now
    );

    expect(result).toMatchObject({ ok: true, collection: { tripScope } });
    expect(db.codCollection.create.mock.calls[0][0].data).toMatchObject(tripScope);
    expect(
      JSON.parse(db.mobileFinanceCommand.create.mock.calls[0][0].data.resultJson)
    ).toMatchObject({ tripScope });
    expect(logAction.mock.calls[0][1].changes.after.tripScope).toEqual(tripScope);
  });

  it("refuses an offline command whose movement was moved before replay", async () => {
    const db = tx({ movement: null, load: load({ tripLoads: [{ tripId: "trip-2" }] }) });
    const result = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      db as never,
      now
    );
    expect(result).toEqual({ ok: false, reason: "scope_conflict" });
    expect(db.codCollection.create).not.toHaveBeenCalled();
  });

  it("refuses COD on the first undelivered VIN of a two-VIN load", async () => {
    const db = tx({
      movement: movement({
        trip: {
          driverId: "driver-1",
          status: "InProgress",
          movements: [
            { id: "movement-1", loadId: "load-1", status: "PickedUp" },
            { id: "movement-2", loadId: "load-1", status: "PickedUp" },
          ],
        },
      }),
    });
    const result = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      db as never,
      now
    );
    expect(result).toEqual({ ok: false, reason: "scope_conflict" });
  });

  it("refuses Direct COD writes and prompts for active Trip-owned work", async () => {
    const writeDb = tx({});
    expect(
      await reportCodCollection(actor, "load-1", input, {}, writeDb as never, now)
    ).toEqual({ ok: false, reason: "scope_conflict" });

    const readDb = tx({});
    const prompt = await readCodPrompt(
      actor,
      "load-1",
      { canReport: true },
      readDb as never
    );
    expect(prompt).toMatchObject({ status: "ok", prompt: { canReport: false } });
  });

  it("preserves exact lost-ACK replay but rejects a scope collision", async () => {
    const replayDb = tx({ ledger: ledger() });
    const replay = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      replayDb as never,
      now
    );
    expect(replay).toMatchObject({ ok: true, replayed: true, collection: { tripScope } });
    expect(replayDb.load.findFirst).not.toHaveBeenCalled();

    const collisionDb = tx({ ledger: ledger() });
    const collision = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope: { ...tripScope, movementId: "movement-other" } },
      {},
      collisionDb as never,
      now
    );
    expect(collision).toEqual({ ok: false, reason: "idempotency_collision" });
  });
});
