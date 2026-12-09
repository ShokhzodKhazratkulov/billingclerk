import { describe, it, expect, vi } from "vitest";

/**
 * The inspection TRANSITION table. The condition-attestation rules that share
 * these transitions live in `inspection-attestation.test.ts` (600-LOC ratchet,
 * split by subject); both drive the same fixtures from
 * `inspection-test-helpers.ts`.
 */
import {
  getOrCreateActiveInspection,
  applyInspectionSave,
  signPickup,
  signDelivery,
  voidInspection,
} from "./inspection";
import type { Db } from "./inspection";
import { PHOTO_ANGLES } from "./inspection-shared";
import { draftRow, fakeTx, INSP, ORG } from "./inspection-test-helpers";

// ── getOrCreateActiveInspection ────────────────────────────────────────────

describe("getOrCreateActiveInspection — one active inspection per load", () => {
  it("returns the existing non-voided inspection without creating", async () => {
    const row = draftRow("PickupSigned");
    const tx = fakeTx(row);
    const got = await getOrCreateActiveInspection(ORG, "load_1", tx);
    expect(got).toBe(row);
    expect(tx.loadInspection.create).not.toHaveBeenCalled();
  });

  it("creates when none exists", async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [{ enabled: true }]),
      load: { findFirst: vi.fn(async () => ({ orderId: "order_1", assignedVehicles: [{ id: "veh_1" }] })) },
      loadInspection: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: INSP,
          status: "Draft",
          ...data,
        })),
      },
    } as unknown as Db;
    const got = await getOrCreateActiveInspection(ORG, "load_1", tx);
    expect(got).toMatchObject({ orgId: ORG, loadId: "load_1", status: "Draft" });
  });

  it("PROPAGATES the unique violation when the create loses the race (F8) — no in-tx re-query", async () => {
    // F8: recovering inside the aborted tx would throw "current transaction is
    // aborted" under Postgres, so the helper must let the P2002 bubble up and
    // NOT issue a second findFirst on the dead tx. The mint route retries the
    // whole withOrg on a fresh tx.
    const findFirst = vi.fn(async () => null);
    const create = vi.fn(async () => {
      throw Object.assign(new Error("unique constraint"), { code: "P2002" });
    });
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [{ enabled: true }]),
      load: { findFirst: vi.fn(async () => ({ orderId: "order_1", assignedVehicles: [{ id: "veh_1" }] })) },
      loadInspection: { findFirst, create },
    } as unknown as Db;
    await expect(getOrCreateActiveInspection(ORG, "load_1", tx)).rejects.toMatchObject({
      code: "P2002",
    });
    // One legacy-conflict read + one Vehicle read; no aborted-tx recovery query.
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});

// ── transition table (C-2/C-7: the WHERE clause is the guard) ─────────────

describe("signPickup — Draft → PickupSigned, single-use", () => {
  const input = {
    consignorName: "Jane Shipper",
    consignorSignatureKey: "documents/inspections/org_a/2026/07/sig1.png",
    pickupDriverSignatureKey: "documents/inspections/org_a/2026/07/sig2.png",
  };

  it("signs from Draft (ok) and stamps status/signedAt", async () => {
    const row = draftRow();
    expect(await signPickup(ORG, INSP, input, fakeTx(row))).toEqual({ ok: true });
    expect(row.status).toBe("PickupSigned");
    expect(row.pickupSignedAt).toBeInstanceOf(Date);
    expect(row.consignorName).toBe("Jane Shipper");
  });

  it("atomically persists the server-minted execution scope with pickup", async () => {
    const row = draftRow() as ReturnType<typeof draftRow> & {
      pickupExecutionScope?: unknown;
    };
    const executionScope = {
      kind: "Trip" as const,
      driverId: "driver_1",
      loadId: "load_1",
      vehicleId: "veh_1",
      tripId: "trip_1",
      stopId: "stop_1",
      movementId: "movement_1",
    };

    await signPickup(
      ORG,
      INSP,
      { ...input, executionScope },
      fakeTx(row)
    );

    expect(row.pickupExecutionScope).toEqual(executionScope);
    expect(row.status).toBe("PickupSigned");
  });

  it("rejects a signed BOL with any required angle missing", async () => {
    const row = draftRow();
    expect(
      await signPickup(
        ORG,
        INSP,
        input,
        fakeTx(row, { photoAngles: PHOTO_ANGLES.filter((angle) => angle !== "odometer") })
      )
    ).toEqual({
      ok: false,
      reason: "insufficient_evidence",
      missingAngles: ["odometer"],
    });
    expect(row.status).toBe("Draft");
  });

  it("conflicts on PickupSigned (double-tap / replay)", async () => {
    const row = draftRow("PickupSigned");
    expect(await signPickup(ORG, INSP, input, fakeTx(row))).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(row.status).toBe("PickupSigned"); // untouched
  });

  it("acknowledges a signed pickup replay with the same stable mutation ID", async () => {
    const row = {
      ...draftRow("PickupSigned"),
      pickupClientMutationId: "pickup-sign-request-1",
    };
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...input, clientMutationId: "pickup-sign-request-1" },
        fakeTx(row)
      )
    ).toEqual({ ok: true, replayed: true });
  });

  it("conflicts on Completed and Voided", async () => {
    expect(await signPickup(ORG, INSP, input, fakeTx(draftRow("Completed")))).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(await signPickup(ORG, INSP, input, fakeTx(draftRow("Voided")))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("conflicts for the wrong org (tenant scope in the WHERE)", async () => {
    const row = draftRow();
    expect(await signPickup("org_b", INSP, input, fakeTx(row))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });
});

// ── The condition attestation: recorded and clamped, never refused (PR C) ───


describe("signDelivery — PickupSigned → Completed, single-use", () => {
  const input = {
    consigneeName: "Bob Receiver",
    consigneeSignatureKey: "documents/inspections/org_a/2026/07/sig3.png",
  };

  it("rejects delivery when pickup was skipped", async () => {
    const row = draftRow();
    expect(await signDelivery(ORG, INSP, input, fakeTx(row))).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(row.status).toBe("Draft");
  });

  it("signs from PickupSigned (the normal path)", async () => {
    const row = draftRow("PickupSigned");
    expect(await signDelivery(ORG, INSP, input, fakeTx(row))).toEqual({ ok: true });
    expect(row.status).toBe("Completed");
  });

  it("atomically persists the server-minted execution scope with delivery", async () => {
    const row = draftRow("PickupSigned") as ReturnType<typeof draftRow> & {
      deliveryExecutionScope?: unknown;
    };
    const executionScope = {
      kind: "Trip" as const,
      driverId: "driver_1",
      loadId: "load_1",
      vehicleId: "veh_1",
      tripId: "trip_1",
      stopId: "stop_2",
      movementId: "movement_1",
    };

    await signDelivery(
      ORG,
      INSP,
      { ...input, executionScope },
      fakeTx(row)
    );

    expect(row.deliveryExecutionScope).toEqual(executionScope);
    expect(row.status).toBe("Completed");
  });

  it("conflicts on Completed (replay) and Voided", async () => {
    expect(await signDelivery(ORG, INSP, input, fakeTx(draftRow("Completed")))).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(await signDelivery(ORG, INSP, input, fakeTx(draftRow("Voided")))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("acknowledges a completed delivery replay with the same stable mutation ID", async () => {
    const row = {
      ...draftRow("Completed"),
      deliveryClientMutationId: "delivery-sign-request-1",
    };
    expect(
      await signDelivery(
        ORG,
        INSP,
        { ...input, clientMutationId: "delivery-sign-request-1" },
        fakeTx(row)
      )
    ).toEqual({ ok: true, replayed: true });
  });
});

describe("voidInspection — any non-voided → Voided, terminal", () => {
  it("serializes the void on the owning Order before changing evidence state", async () => {
    const tx = fakeTx(draftRow("Completed"));

    await voidInspection(ORG, INSP, "incorrect evidence", tx);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.loadInspection.updateMany.mock.invocationCallOrder[0]
    );
  });

  it("voids from Draft/PickupSigned/Completed with the reason", async () => {
    for (const status of ["Draft", "PickupSigned", "Completed"]) {
      const row = draftRow(status);
      expect(await voidInspection(ORG, INSP, "wrong vehicle", fakeTx(row))).toEqual({ ok: true });
      expect(row.status).toBe("Voided");
      expect(row.voidReason).toBe("wrong vehicle");
      expect(row.voidedAt).toBeInstanceOf(Date);
    }
  });

  it("conflicts when already Voided", async () => {
    expect(await voidInspection(ORG, INSP, "again", fakeTx(draftRow("Voided")))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });
});

// ── applyInspectionSave — pre-sign only ────────────────────────────────────

describe("applyInspectionSave — field saves are rejected once the phase is signed", () => {
  it("pickup save on Draft → ok, conditions stored as CSV", async () => {
    const row = draftRow();
    const res = await applyInspectionSave(
      ORG,
      INSP,
      "Pickup",
      { odometer: 12345, conditions: ["Dark", "Rain"], partyName: "Jane" },
      fakeTx(row)
    );
    expect(res).toEqual({ ok: true });
    expect(row.pickupOdometer).toBe(12345);
    expect(row.pickupConditions).toBe("Dark,Rain");
    expect(row.consignorName).toBe("Jane");
  });

  it("pickup save AFTER pickup signed → conflict (C-2 server-side, not display-only)", async () => {
    const row = draftRow("PickupSigned");
    const res = await applyInspectionSave(ORG, INSP, "Pickup", { odometer: 1 }, fakeTx(row));
    expect(res).toEqual({ ok: false, reason: "conflict" });
    expect(row.pickupOdometer).toBeUndefined();
  });

  it("delivery save on PickupSigned → ok (delivery still unsigned)", async () => {
    const row = draftRow("PickupSigned");
    const res = await applyInspectionSave(
      ORG,
      INSP,
      "Delivery",
      { odometer: 12400, keysCount: 2, exception: "scratch on hood", partyName: "Bob" },
      fakeTx(row)
    );
    expect(res).toEqual({ ok: true });
    expect(row.deliveryOdometer).toBe(12400);
    expect(row.keysCount).toBe(2);
    expect(row.consigneeException).toBe("scratch on hood");
    expect(row.consigneeName).toBe("Bob");
  });

  it("delivery save on Completed → conflict", async () => {
    const row = draftRow("Completed");
    expect(await applyInspectionSave(ORG, INSP, "Delivery", { odometer: 1 }, fakeTx(row))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("a save with no phase-applicable fields is a no-op success (nothing written)", async () => {
    const row = draftRow();
    const tx = fakeTx(row);
    // keysCount is delivery-only → ignored on a Pickup save.
    expect(await applyInspectionSave(ORG, INSP, "Pickup", { keysCount: 3 }, tx)).toEqual({ ok: true });
    expect(tx.loadInspection.updateMany).not.toHaveBeenCalled();
  });
});
