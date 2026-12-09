import { describe, expect, it } from "vitest";
import { fakeTx, ORG } from "./pti-fake-tx.fixture";

/**
 * The fake tx IS the unit suite's guard against D-2026-0909-4 (C-78: a nested
 * create carrying `orgId`, which the real Prisma client refuses because every
 * PtiInspection child reaches its parent through the composite
 * [orgId, inspectionId] key). A guard nobody tests is a guard that can quietly
 * stop guarding, and the first version only knew four relation names by hand —
 * a new composite child would have been unwatched until someone remembered to
 * edit the list. These cases pin the general behaviour.
 */
describe("fakeTx rejects orgId in any nested write, not a hand-kept list", () => {
  const parent = {
    orgId: ORG,
    driverId: "driver_1",
    type: "PreTrip",
    status: "Completed",
    shiftDate: new Date("2026-09-09T00:00:00.000Z"),
  };
  const message = /Unknown argument `orgId` in/;

  it("accepts the real submit shape: a top-level orgId scalar with clean nested rows", async () => {
    const { create } = fakeTx();
    await expect(
      create({
        data: {
          ...parent,
          items: { create: [{ sectionKey: "engine", itemKey: "oil_level", result: "Pass" }] },
          defects: { create: [] },
        },
      })
    ).resolves.toMatchObject({ id: "pti_new" });
  });

  it("rejects orgId in a relation the old allowlist never named", async () => {
    const { create } = fakeTx();
    await expect(
      create({
        data: {
          ...parent,
          // Not "items"/"defects"/"photos"/"priorReview": the next composite
          // child someone adds. It must be caught without editing the fake.
          workOrders: { create: [{ orgId: ORG, summary: "Replace the seal" }] },
        },
      })
    ).rejects.toThrow(/Unknown argument `orgId` in workOrders\.create/);
  });

  it("rejects orgId smuggled through createMany, connectOrCreate and upsert", async () => {
    const shapes: Record<string, unknown>[] = [
      { items: { createMany: { data: [{ orgId: ORG, itemKey: "oil_level" }] } } },
      { photos: { connectOrCreate: [{ where: { id: "p1" }, create: { orgId: ORG, fileKey: "k" } }] } },
      { priorReview: { upsert: { where: { id: "r1" }, create: { orgId: ORG }, update: {} } } },
      { priorReview: { upsert: { where: { id: "r1" }, create: {}, update: { orgId: ORG } } } },
    ];
    for (const shape of shapes) {
      const { create } = fakeTx();
      await expect(create({ data: { ...parent, ...shape } })).rejects.toThrow(message);
    }
  });

  it("leaves non-relation values alone: a Date, a JSON array and a scalar are not nested writes", async () => {
    const { create } = fakeTx();
    await expect(
      create({
        data: {
          ...parent,
          startedAt: new Date("2026-09-09T12:00:00.000Z"),
          zoneTimings: [{ zoneKey: "engine", enteredAt: "x", clearedAt: "y" }],
          odometer: 412_800,
          items: { create: [] },
        },
      })
    ).resolves.toMatchObject({ id: "pti_new" });
  });
});
