import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OrgSession } from "@/lib/require-auth";
import type { CreateTripWireInput } from "./contract";
import { hashTripCommandIntent } from "./command-store";
import { createTripFromWire } from "./create";
import { mintTripLocationReceipt } from "./location-receipt";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
} as OrgSession;
const now = new Date("2026-08-24T12:00:00.000Z");
const oldSecret = process.env.BETTER_AUTH_SECRET;

function receipt(scope = actor, storage: "temporary" | "permanent" = "permanent") {
  return mintTripLocationReceipt({
    orgId: scope.orgId,
    userId: scope.userId,
    mapboxId: "place.1",
    storage,
    location: {
      name: "Detroit yard",
      address: "1 Test Way",
      city: "Detroit",
      state: "MI",
      postalCode: "48201",
      locationType: "address",
      latitude: 42.3314,
      longitude: -83.0458,
    },
    now,
  });
}

function input(startAnchorReceipt: string): CreateTripWireInput {
  return {
    requestId: "create-shell",
    plannedStartAt: null,
    plannedEndAt: null,
    startAnchorReceipt,
    endAnchorReceipt: null,
    candidateSelections: [],
  };
}

function txWith(existing: unknown = null): Prisma.TransactionClient {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    tripCommand: { findFirst: vi.fn().mockResolvedValue(existing) },
  } as unknown as Prisma.TransactionClient;
}

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "trip-location-test-secret-32";
});

afterAll(() => {
  if (oldSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = oldSecret;
});

describe("createTripFromWire location authority", () => {
  it("refuses temporary, tampered, cross-org, cross-user, and expired anchors", async () => {
    const cases = [
      { token: receipt(actor, "temporary"), code: "trip_anchor_not_permanent", at: now },
      { token: `${receipt()}x`, code: "trip_anchor_receipt_invalid", at: now },
      {
        token: receipt({ ...actor, orgId: "org-b" }),
        code: "trip_anchor_receipt_invalid",
        at: now,
      },
      {
        token: receipt({ ...actor, userId: "user-b" }),
        code: "trip_anchor_receipt_invalid",
        at: now,
      },
      {
        token: receipt(),
        code: "trip_anchor_receipt_invalid",
        at: new Date(now.getTime() + 31 * 60_000),
      },
    ];
    for (const entry of cases) {
      const tx = txWith();
      await expect(createTripFromWire(tx, actor, input(entry.token), entry.at))
        .resolves.toMatchObject({ ok: false, code: entry.code });
      expect((tx as unknown as { trip?: { create?: unknown } }).trip?.create).toBeUndefined();
    }
  });

  it("replays the stored create receipt before checking an expired wire receipt", async () => {
    const wire = input("expired-or-no-longer-verifiable");
    const { requestId, startAnchorReceipt, endAnchorReceipt, candidateSelections, ...businessInput } = wire;
    const payloadHash = hashTripCommandIntent("create", null, {
      wireVersion: 1,
      ...businessInput,
      startAnchorReceipt: startAnchorReceipt ?? null,
      endAnchorReceipt: endAnchorReceipt ?? null,
      candidateSelections,
    });
    const stored = {
      tripId: "trip-1",
      command: "create",
      payloadHash,
      result: {
        tripId: "trip-1",
        tripNumber: "TRIP-000001",
        status: "Planning",
        version: 0,
        effect: "created",
      },
    };
    await expect(createTripFromWire(txWith(stored), actor, wire, now)).resolves.toEqual({
      ok: true,
      receipt: stored.result,
    });
    expect(requestId).toBe("create-shell");
  });
});
