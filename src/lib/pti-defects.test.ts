import { describe, expect, it, vi } from "vitest";
import type { MobileContext } from "@/lib/mobile/context";
import type { Db } from "@/lib/pti-db";
import { listOpenPtiDefects, markPtiDefectRepaired } from "./pti-defects";

const OWNER: MobileContext = {
  userId: "owner_1",
  email: "owner@example.com",
  orgId: "org_1",
  role: "owner",
  driverId: null,
};

function fakeTx(options: { status?: string; count?: number } = {}) {
  const updateMany = vi.fn(async () => ({ count: options.count ?? 1 }));
  const tx = {
    $executeRaw: vi.fn(async () => 1),
    ptiDefect: {
      findMany: vi.fn(async () => [
        {
          id: "defect_1",
          inspectionId: "inspection_1",
          sectionKey: "brakes",
          itemKey: "hoses",
          severity: "OutOfService",
          status: "Open",
          note: "Air leak",
          reportedAt: new Date("2026-08-12T12:00:00.000Z"),
          inspection: {
            type: "PreTrip",
            shiftDate: new Date("2026-08-12T00:00:00.000Z"),
            truckId: "truck_1",
            trailerId: null,
            truckLabelSnapshot: "101",
            trailerLabelSnapshot: null,
            driver: { name: "Marcus Reed" },
          },
        },
      ]),
      findFirst: vi.fn(async () => ({ id: "defect_1", status: options.status ?? "Open" })),
      updateMany,
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  return { tx: tx as unknown as Db, updateMany };
}

describe("PTI defect lifecycle", () => {
  it("filters out defects whose parent inspection was voided", async () => {
    const { tx } = fakeTx();
    const result = await listOpenPtiDefects(OWNER, tx);
    expect(result?.[0]).toMatchObject({
      id: "defect_1",
      severity: "OutOfService",
      truckLabelSnapshot: "101",
    });
    expect(vi.mocked(tx.ptiDefect.findMany).mock.calls[0]?.[0]?.where).toMatchObject({
      inspection: { status: "Completed" },
    });
  });

  it("refuses a driver even if this function is called outside the route", async () => {
    const { tx } = fakeTx();
    const result = await markPtiDefectRepaired(
      { ...OWNER, role: "driver", driverId: "driver_1" },
      { defectId: "defect_1", resolutionNote: "Replaced hose" },
      {},
      tx
    );
    expect(result).toEqual({ ok: false, reason: "forbidden" });
    expect(tx.ptiDefect.findFirst).not.toHaveBeenCalled();
  });

  it("records repair evidence with a compare-and-set transition", async () => {
    const { tx, updateMany } = fakeTx();
    const result = await markPtiDefectRepaired(
      OWNER,
      { defectId: "defect_1", resolutionNote: "Replaced and pressure tested hose" },
      {},
      tx
    );
    expect(result).toEqual({ ok: true, replayed: false });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "Open" }),
        data: expect.objectContaining({
          status: "Repaired",
          resolvedByUserId: OWNER.userId,
          resolutionNote: "Replaced and pressure tested hose",
        }),
      })
    );
  });

  it("treats a repeated repair request as an idempotent replay", async () => {
    const { tx, updateMany } = fakeTx({ status: "Repaired" });
    const result = await markPtiDefectRepaired(
      OWNER,
      { defectId: "defect_1", resolutionNote: "Already repaired" },
      {},
      tx
    );
    expect(result).toEqual({ ok: true, replayed: true });
    expect(updateMany).not.toHaveBeenCalled();
  });
});
