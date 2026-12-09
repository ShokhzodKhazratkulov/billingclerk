/**
 * The seam between the new custody refusals and the Mini App that has to render
 * them.
 *
 * F5 added refusal kinds `/api/tma/deliver` and `/api/tma/start` could never
 * return before (unresolved COD, an uninspected car on the manifest, an
 * all-waived load). The client is out of scope for that work, so the question
 * that actually matters is whether it BREAKS on them. Answering it from
 * `request.ts` alone would be a claim; this drives the REAL route responses
 * through the REAL `tmaJson` and asserts what a driver ends up seeing.
 *
 * `load-detail.tsx` renders every one of these mutations the same way —
 * `onError: (error: Error) => toast.error(error.message)` — so the Error
 * message this produces IS the toast. No client change is required, and none
 * was made.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PHOTO_ANGLES } from "@/lib/inspection-shared";

vi.mock("@/lib/tma/platform/telegram-host", () => ({
  initDataRaw: () => "query_id=AA&hash=ab12",
}));

const requireTma = vi.fn();
const withOrg = vi.fn();

vi.mock("@/lib/require-tma", () => ({
  requireTma: (...args: unknown[]) => requireTma(...args),
  tmaAuditActor: () => ({ orgId: "org-1", userId: "tma:42", email: "", role: "driver" }),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/telegram/operator-driver-event", () => ({
  notifyOperatorDriverEvent: vi.fn(),
}));
vi.mock("@/lib/load-checkin-server", () => ({ createLoadCheckin: vi.fn() }));
vi.mock("@/lib/trips/ownership", () => ({
  takeLoadOwnerLock: vi.fn(),
  readActiveTripOwner: vi.fn(async () => null),
}));

import { POST as deliverPOST } from "@/app/api/tma/deliver/route";
import { POST as startPOST } from "@/app/api/tma/start/route";
import { tmaJson, TmaAuthError } from "@/lib/tma/request";

const SIGNED = new Date("2026-08-16T12:00:00.000Z");
const VINS: Record<string, string> = {
  v1: "1HGCM82633A004351",
  v2: "1HGCM82633A004352",
};

function vehicle(id: string) {
  return { id, rawVin: VINS[id], normalizedVin: VINS[id], vehicleInfo: `Car ${id}` };
}

function inspection(vehicleId: string | null) {
  return {
    vehicleId,
    pickupSignedAt: SIGNED,
    deliverySignedAt: SIGNED,
    photos: [
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Pickup", angle })),
      ...PHOTO_ANGLES.map((angle) => ({ phase: "Delivery", angle })),
    ],
  };
}

function baseLoad(overrides: Record<string, unknown> = {}) {
  return {
    id: "load-1",
    driverId: "driver-1",
    status: "InTransit",
    paymentTerms: null,
    deliveryDate: null,
    paymentMethod: "BILL",
    codCollection: null,
    assignedVehicles: [vehicle("v1")],
    inspections: [inspection("v1")],
    operationsExceptions: [],
    ...overrides,
  };
}

/** Runs the real route, then hands its real Response to the real tmaJson. */
async function driverSees(
  route: (request: never) => Promise<Response>,
  load: Record<string, unknown>
): Promise<{ error: Error; status: number }> {
  withOrg.mockImplementation((_org: string, fn: (t: unknown) => unknown) =>
    fn({
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [{ id: "driver-1", truckId: null, trailerId: null }]),
      orgConfig: { findMany: vi.fn(async () => []) },
      loadWorkflow: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      trip: { findMany: vi.fn(async () => []) },
      tripStop: { findMany: vi.fn(async () => []) },
      driver: { findFirst: vi.fn(async () => ({ truckId: null, trailerId: null })) },
      load: {
        findFirst: async () => load,
        updateMany: async () => ({ count: 1 }),
      },
      financials: { findFirst: async () => null, upsert: async () => ({}) },
    })
  );
  const response = await route({
    json: async () => ({ loadId: "load-1" }),
    headers: { get: () => null },
  } as never);
  const status = response.status;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  try {
    await tmaJson("/api/tma/deliver", { method: "POST" });
  } catch (error) {
    return { error: error as Error, status };
  }
  throw new Error("expected the refusal to reject");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  requireTma.mockResolvedValue({
    orgId: "org-1",
    role: "driver",
    driverId: "driver-1",
    telegramId: "42",
  });
});

describe("the driver sees a readable sentence, not a crash", () => {
  it("renders the COD refusal as its own sentence", async () => {
    const { error, status } = await driverSees(
      deliverPOST,
      baseLoad({ paymentMethod: "COD", codCollection: null })
    );
    expect(status).toBe(409);
    expect(error).toBeInstanceOf(Error);
    // NOT the "Request failed (409)" fallback: the body's message survived.
    expect(error.message).toContain("collection outcome");
    expect(error.message).not.toContain("Request failed");
  });

  it("renders an uninspected car on the manifest as the evidence sentence", async () => {
    const { error, status } = await driverSees(
      deliverPOST,
      baseLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1")],
      })
    );
    expect(status).toBe(409);
    expect(error.message).toBe(
      "Sign the complete pickup and delivery inspections before completion."
    );
  });

  it("renders an all-waived load as the dispatch sentence", async () => {
    const only = vehicle("v1");
    const { error } = await driverSees(
      deliverPOST,
      baseLoad({
        assignedVehicles: [only],
        inspections: [],
        operationsExceptions: [
          {
            vehicleId: only.id,
            vehicleVin: only.normalizedVin,
            vehicleLabel: only.vehicleInfo,
          },
        ],
      })
    );
    expect(error.message).toContain("Dispatch");
  });

  it("renders a start refusal the same way", async () => {
    const { error, status } = await driverSees(
      startPOST,
      baseLoad({
        status: "Pending",
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1")],
      })
    );
    expect(status).toBe(409);
    expect(error.message).toBe(
      "Sign the complete pickup inspection before starting transit."
    );
  });

  it("never degrades a custody refusal into the reopen-from-Telegram screen", async () => {
    // A 401 makes the client swap the whole screen. A refusal must stay a
    // toast, so a driver who simply has a car left to inspect is not told their
    // session died.
    const { error } = await driverSees(
      deliverPOST,
      baseLoad({ paymentMethod: "COD", codCollection: null })
    );
    expect(error).not.toBeInstanceOf(TmaAuthError);
    expect(error.name).toBe("Error");
  });

  it("produces a non-empty message for every refusal, so no toast renders blank", async () => {
    const cases = [
      baseLoad({ paymentMethod: "COD", codCollection: null }),
      baseLoad({
        assignedVehicles: [vehicle("v1"), vehicle("v2")],
        inspections: [inspection("v1")],
      }),
      baseLoad({ assignedVehicles: [], inspections: [] }),
    ];
    for (const load of cases) {
      const { error } = await driverSees(deliverPOST, load);
      expect(error.message.trim().length).toBeGreaterThan(0);
    }
  });
});
