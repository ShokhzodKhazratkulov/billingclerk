import { describe, it, expect, vi } from "vitest";
import { submitPti } from "./pti";
import type { MobileContext } from "@/lib/mobile/context";
import { ACTOR, DRIVER, ORG, baseInput, fakeTx } from "./pti-fake-tx.fixture";

describe("submitPti — no driver profile", () => {
  it("refuses an office actor with no driverId", async () => {
    const { tx } = fakeTx();
    const officeActor: MobileContext = { ...ACTOR, role: "dispatcher", driverId: null };
    const result = await submitPti(officeActor, baseInput(), tx);
    expect(result).toEqual({ ok: false, reason: "no_driver_profile" });
  });
});

describe("submitPti — replay (idempotency)", () => {
  it("returns the existing row byte-stable, and never looks up a template", async () => {
    const replayRow = {
      id: "pti_existing",
      driverId: DRIVER,
      type: "PreTrip",
      truckId: "truck_1",
      trailerId: "trailer_1",
      tripId: "trip_1",
      truckLabelSnapshot: "T-101",
      trailerLabelSnapshot: "C-7",
      equipmentLabel: "T-101",
      shiftDate: new Date("2026-08-05T00:00:00.000Z"),
      odometer: 100_000,
      startedAt: new Date(Date.now() - 20 * 60_000),
      completedAt: new Date(Date.now() - 10 * 60_000),
      durationSec: 600,
      hasDefects: false,
      safeToOperate: true,
      status: "Completed",
      items: [{ sectionKey: "engine", itemKey: "oil_level", result: "Pass", note: null }],
      defects: [],
    };
    const { tx } = fakeTx({ replay: replayRow });
    const result = await submitPti(ACTOR, baseInput(), tx);
    expect(result).toMatchObject({ ok: true, replayed: true });
    if (result.ok) expect(result.inspection.id).toBe("pti_existing");
    expect(tx.ptiChecklistTemplate.findFirst).not.toHaveBeenCalled();
    expect(tx.ptiInspection.create).not.toHaveBeenCalled();
  });

  it("fails closed when the organization-level replay key belongs to another driver", async () => {
    const replayRow = {
      id: "pti_other_driver",
      driverId: "driver_2",
      type: "PreTrip",
      truckId: "truck_2",
      trailerId: null,
      tripId: null,
      truckLabelSnapshot: "T-202",
      trailerLabelSnapshot: null,
      equipmentLabel: "T-202",
      shiftDate: new Date("2026-08-05T00:00:00.000Z"),
      odometer: 50_000,
      startedAt: new Date(Date.now() - 20 * 60_000),
      completedAt: new Date(Date.now() - 10 * 60_000),
      durationSec: 600,
      hasDefects: false,
      safeToOperate: true,
      status: "Completed",
      items: [],
      defects: [],
    };
    const { tx } = fakeTx({ replay: replayRow });

    await expect(submitPti(ACTOR, baseInput(), tx)).resolves.toEqual({
      ok: false,
      reason: "client_mutation_conflict",
    });
    expect(tx.ptiChecklistTemplate.findFirst).not.toHaveBeenCalled();
    expect(tx.ptiInspection.create).not.toHaveBeenCalled();
  });
});

describe("submitPti — template lookup", () => {
  it("400s (invalid_items reason not applicable) — 404-worthy template_not_found", async () => {
    const { tx } = fakeTx({ template: null });
    const result = await submitPti(ACTOR, baseInput(), tx);
    expect(result).toEqual({ ok: false, reason: "template_not_found" });
  });
});

describe("submitPti — totality validation (server re-validates against the REAL template)", () => {
  it("rejects a submission missing a template item", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({ items: [{ sectionKey: "engine", itemKey: "oil_level", result: "Pass" }] }),
      tx
    );
    expect(result.ok).toBe(false);
    if (!result.ok && result.reason === "invalid_items") {
      expect(result.issues.some((i) => i.includes("brakes:chambers"))).toBe(true);
    } else {
      throw new Error("expected invalid_items");
    }
  });

  it("rejects an unknown item key not on the template", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        items: [
          { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
          { sectionKey: "brakes", itemKey: "chambers", result: "Pass" },
          { sectionKey: "engine", itemKey: "not_real", result: "Pass" },
        ],
      }),
      tx
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid_items" });
  });

  it("rejects a critical Fail item with no note", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        items: [
          { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
          { sectionKey: "brakes", itemKey: "chambers", result: "Fail" },
        ],
      }),
      tx
    );
    expect(result).toMatchObject({ ok: false, reason: "invalid_items" });
  });
});

describe("submitPti — safeToOperate / hasDefects derivation (C-2: never trust the client)", () => {
  it("OutOfService severity on a Fail item makes safeToOperate false", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        items: [
          { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
          {
            sectionKey: "brakes",
            itemKey: "chambers",
            result: "Fail",
            note: "chamber cracked, air leaking fast",
            severity: "OutOfService",
          },
        ],
      }),
      tx
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.inspection.hasDefects).toBe(true);
      expect(result.inspection.safeToOperate).toBe(false);
      expect(result.inspection.defects).toHaveLength(1);
      expect(result.inspection.defects[0].severity).toBe("OutOfService");
    }
    expect(tx.truck.updateMany).toHaveBeenCalledWith({
      where: { id: "truck_1", orgId: ORG, status: "Active" },
      data: { status: "OutOfService" },
    });
    expect(tx.trailer.updateMany).toHaveBeenCalledWith({
      where: { id: "trailer_1", orgId: ORG, status: "Active" },
      data: { status: "OutOfService" },
    });
    const lockKeys = vi.mocked(tx.$executeRaw).mock.calls.map((call) => call[1]);
    expect(lockKeys).toEqual([
      `${ORG}:pti:cmid-abc12345`,
      `pti-settings:${ORG}`,
      `${ORG}:fleet-asset:trailer:trailer_1`,
      `${ORG}:fleet-asset:truck:truck_1`,
      `pti-rig:${ORG}:driver_1:truck_1:trailer_1`,
    ]);
    const lastAssetLockOrder = vi.mocked(tx.$executeRaw).mock.invocationCallOrder[3];
    expect(lastAssetLockOrder).toBeLessThan(
      vi.mocked(tx.trip.findMany).mock.invocationCallOrder[0]
    );
    expect(lastAssetLockOrder).toBeLessThan(
      vi.mocked(tx.truck.updateMany).mock.invocationCallOrder[0]
    );
  });

  it("Minor-only defects leave safeToOperate true", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        items: [
          { sectionKey: "engine", itemKey: "oil_level", result: "Fail", note: "slightly low" },
          { sectionKey: "brakes", itemKey: "chambers", result: "Pass" },
        ],
      }),
      tx
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.inspection.hasDefects).toBe(true);
      expect(result.inspection.safeToOperate).toBe(true);
    }
    expect(tx.truck.updateMany).not.toHaveBeenCalled();
  });

  it("throws when the selected truck cannot be grounded so the transaction rolls back", async () => {
    const { tx } = fakeTx({ truckGroundCount: 0 });
    await expect(
      submitPti(
        ACTOR,
        baseInput({
          items: [
            { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
            {
              sectionKey: "brakes",
              itemKey: "chambers",
              result: "Fail",
              note: "brake chamber is inoperative",
              severity: "OutOfService",
            },
          ],
        }),
        tx
      )
    ).rejects.toThrow("selected truck was not Active");
    expect(tx.trailer.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("throws when the selected trailer cannot be grounded so the transaction rolls back", async () => {
    const { tx } = fakeTx({ trailerGroundCount: 0 });
    await expect(
      submitPti(
        ACTOR,
        baseInput({
          items: [
            { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
            {
              sectionKey: "brakes",
              itemKey: "chambers",
              result: "Fail",
              note: "brake chamber is inoperative",
              severity: "OutOfService",
            },
          ],
        }),
        tx
      )
    ).rejects.toThrow("selected trailer was not Active");
    expect(tx.truck.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("NeedsRepair-only defects also leave safeToOperate true", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        items: [
          {
            sectionKey: "engine",
            itemKey: "oil_level",
            result: "Fail",
            note: "needs a top-off before next trip",
            severity: "NeedsRepair",
          },
          { sectionKey: "brakes", itemKey: "chambers", result: "Pass" },
        ],
      }),
      tx
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.inspection.safeToOperate).toBe(true);
  });

  it("all-Pass leaves hasDefects false and no defect rows created", async () => {
    const { tx, create } = fakeTx();
    const result = await submitPti(ACTOR, baseInput(), tx);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.inspection.hasDefects).toBe(false);
      expect(result.inspection.defects).toHaveLength(0);
    }
    const callArgs = create.mock.calls[0][0] as { data: { defects: { create: unknown[] } } };
    expect(callArgs.data.defects.create).toHaveLength(0);
  });
});

describe("submitPti — durationSec clamp reaches the stored row", () => {
  it("clamps a multi-day span down to 86400", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        startedAt: new Date(Date.now() - 4 * 86_400_000),
        completedAt: new Date(Date.now() - 10 * 60_000),
      }),
      tx
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.inspection.durationSec).toBe(86_400);
  });

  it("rejects completion before the inspection started", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        startedAt: new Date(Date.now() - 10 * 60_000),
        completedAt: new Date(Date.now() - 20 * 60_000),
      }),
      tx
    );
    expect(result).toEqual({ ok: false, reason: "invalid_shift_date" });
  });
});

describe("submitPti — shift-day window (review #328 F1)", () => {
  it("rejects a backdated override — no fabricated streaks, no falsified DVIR days", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({ shiftDateOverride: new Date(Date.now() - 3 * 86_400_000) }),
      tx
    );
    expect(result).toEqual({ ok: false, reason: "invalid_shift_date" });
    expect(tx.ptiInspection.create).not.toHaveBeenCalled();
  });

  it("rejects a future override", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({ shiftDateOverride: new Date(Date.now() + 2 * 86_400_000) }),
      tx
    );
    expect(result).toEqual({ ok: false, reason: "invalid_shift_date" });
  });

  it("rejects a bogus completedAt on the DERIVED path — can't route around the override check", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({
        startedAt: new Date(Date.now() - 10 * 86_400_000),
        completedAt: new Date(Date.now() - 10 * 86_400_000 + 600_000),
        shiftDateOverride: null,
      }),
      tx
    );
    expect(result).toEqual({ ok: false, reason: "invalid_shift_date" });
  });

  it("accepts a yesterday override (graveyard shift)", async () => {
    const { tx } = fakeTx();
    const result = await submitPti(
      ACTOR,
      baseInput({ shiftDateOverride: new Date(Date.now() - 86_400_000) }),
      tx
    );
    expect(result.ok).toBe(true);
  });
});

describe("submitPti — retired template (review #328 F4)", () => {
  it("passes isActive: true in the template lookup so a retired checklist is not submittable", async () => {
    const { tx } = fakeTx();
    await submitPti(ACTOR, baseInput(), tx);
    const where = vi.mocked(tx.ptiChecklistTemplate.findFirst).mock.calls[0]?.[0]?.where;
    expect(where).toMatchObject({ isActive: true });
  });
});
