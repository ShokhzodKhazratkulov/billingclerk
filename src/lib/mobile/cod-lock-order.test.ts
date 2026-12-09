import { beforeEach, describe, expect, it, vi } from "vitest";

const logAction = vi.fn();
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import { reportCodCollection } from "./cod-server";
import type { MobileContext } from "./context";

/**
 * ORDER PIN for the driver COD write path.
 *
 * A deterministic unit test cannot prove the absence of a deadlock, but it CAN
 * pin the acquisition ORDER that makes one impossible. The real
 * `takeAdvisoryXactLock` and `requireTripWritesEnabledTx` run here — nothing is
 * module-mocked — and the fake transaction records every lock statement in the
 * order the path issues it: advisory locks arrive on `$executeRaw`, row locks
 * on `$queryRaw`.
 *
 * The canonical order is `trip-feature:<org>` (the coarsest, org-wide lock, and
 * the FIRST lock every dispatcher Trip route takes) BEFORE the Driver -> Order
 * -> Load row locks. Before this pin the COD path took the feature lock LAST,
 * which is an ABBA cycle against `POST/DELETE /api/trips/[id]/loads`.
 */
const actor = {
  userId: "user-driver",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
} as unknown as MobileContext;
const now = new Date("2026-08-25T12:00:00.000Z");
const tripScope = { tripId: "trip-1", stopId: "stop-delivery", movementId: "movement-1" };
const input = {
  requestId: "req-abcdefgh",
  amountCents: 150_000,
  outcome: "full" as const,
  collectedOn: "2026-08-24",
};

function rowLockLabel(sql: string): string | null {
  if (!/FOR UPDATE/.test(sql)) return null;
  if (/FROM "Driver"/.test(sql)) return "row:Driver";
  if (/FROM "Order"/.test(sql)) return "row:Order";
  if (/FROM "Load"/.test(sql)) return "row:Load";
  return "row:unknown";
}

function instrumentedTx(options: { movement?: unknown; load?: unknown } = {}) {
  const sequence: string[] = [];
  const row = options.load === undefined
    ? {
        id: "load-1",
        loadNumber: "L-1001",
        paymentMethod: "COD",
        driverId: "driver-1",
        customer: { name: "Acme" },
        financials: { grossRate: 150_000, driverPay: 120_000, netProfit: 30_000 },
        compensation: null,
        codCollection: null,
        tripLoads: [{ tripId: "trip-1" }],
      }
    : options.load;
  const tx = {
    sequence,
    $executeRaw: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (/pg_advisory_xact_lock/.test(sql)) sequence.push(`advisory:${String(values[0])}`);
      return Promise.resolve(1);
    }),
    $queryRaw: vi.fn((strings: TemplateStringsArray) => {
      const label = rowLockLabel(strings.join("?"));
      if (label) sequence.push(label);
      return Promise.resolve([{ id: "load-1" }]);
    }),
    load: { findFirst: vi.fn().mockResolvedValue(row) },
    orgConfig: {
      findMany: vi.fn().mockResolvedValue([{ key: "trips.enabled", value: "true" }]),
    },
    vehicleMovement: { findFirst: vi.fn().mockResolvedValue(options.movement ?? null) },
    mobileFinanceCommand: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "ledger-1" }),
    },
    codCollection: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...data,
          loadId: "load-1",
          collectedOn: new Date("2026-08-24T00:00:00.000Z"),
          reportedAt: now,
          load: { loadNumber: "L-1001" },
        })
      ),
      update: vi.fn(),
    },
  };
  return tx;
}

beforeEach(() => vi.clearAllMocks());

describe("COD report lock order", () => {
  it("takes the Trip feature lock BEFORE the Driver/Order/Load row locks", async () => {
    const tx = instrumentedTx({
      movement: {
        status: "PickedUp",
        deliveryStopId: "stop-delivery",
        trip: {
          driverId: "driver-1",
          status: "InProgress",
          movements: [{ id: "movement-1", loadId: "load-1", status: "PickedUp" }],
        },
        tripLoad: { tripId: "trip-1", removedAt: null },
        deliveryStop: { status: "Working" },
      },
    });

    const result = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      tx as never,
      now
    );

    expect(result).toMatchObject({ ok: true });
    expect(tx.sequence).toEqual([
      "advisory:org-1:cod:req-abcdefgh",
      "advisory:trip-feature:org-1",
      "row:Driver",
      "row:Order",
      "row:Load",
      "advisory:org-1:trip:trip-1",
    ]);
  });

  it("still gates first when the Trip-scoped report is refused after the locks", async () => {
    // The scope check runs after every lock, so a refusal must not reorder them.
    const tx = instrumentedTx({ movement: null });

    const result = await reportCodCollection(
      actor,
      "load-1",
      { ...input, tripScope },
      {},
      tx as never,
      now
    );

    expect(result).toEqual({ ok: false, reason: "scope_conflict" });
    expect(tx.sequence.indexOf("advisory:trip-feature:org-1")).toBeLessThan(
      tx.sequence.indexOf("row:Driver")
    );
  });

  it("takes no Trip lock at all for a Direct COD report", async () => {
    const tx = instrumentedTx({
      load: {
        id: "load-1",
        loadNumber: "L-1001",
        paymentMethod: "COD",
        driverId: "driver-1",
        customer: { name: "Acme" },
        financials: { grossRate: 150_000, driverPay: 120_000, netProfit: 30_000 },
        compensation: null,
        codCollection: null,
        tripLoads: [],
      },
    });

    const result = await reportCodCollection(actor, "load-1", input, {}, tx as never, now);

    expect(result).toMatchObject({ ok: true });
    expect(tx.sequence).toEqual([
      "advisory:org-1:cod:req-abcdefgh",
      "row:Driver",
      "row:Order",
      "row:Load",
    ]);
  });
});
