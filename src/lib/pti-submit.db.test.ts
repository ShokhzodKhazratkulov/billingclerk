import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { submitPti, type PtiSubmitInput } from "@/lib/pti";
import { addPtiPhoto } from "@/lib/pti-photo";
import { recoverPtiSubmit } from "@/lib/pti-submit-recovery";
import { ensureActivePtiTemplate } from "@/lib/pti-seed";
import type { MobileContext } from "@/lib/mobile/context";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";
import type { PtiItemInput } from "@/lib/pti-validation";

/**
 * D-2026-0909-4 / C-78: every production PTI submit 500'd with
 * `Unknown argument orgId` because submitPti wrote `orgId` into the NESTED
 * items.create / defects.create literals. PtiItemResult and PtiDefect relate
 * to PtiInspection through the COMPOSITE key [orgId, inspectionId], so Prisma
 * derives orgId from the parent and its nested create input has no such
 * argument. The unit suites never caught it because they drive submitPti
 * through a hand-rolled fake tx (pti-fake-tx.fixture.ts) that accepts any data
 * shape, and the local end-to-end gate stopped at the R2 signature upload,
 * one layer short of the database.
 *
 * This suite drives submitPti through the REAL Prisma client against a real
 * Postgres (customer.db.test.ts convention: DATABASE_URL-gated, its own
 * PrismaClient over PrismaPg + pg.Pool, one Organization and unique ids per
 * run), so the nested-write shape is checked by the engine that rejected it in
 * production.
 */
const URL = process.env.DATABASE_URL;
const RUN = `pti-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `driver-${RUN}`;
const TRUCK_ID = `truck-${RUN}`;

const ACTOR: MobileContext = {
  userId: `user-${RUN}`,
  email: "driver@example.com",
  orgId: ORG_ID,
  role: "driver",
  driverId: DRIVER_ID,
};

describe.skipIf(!URL)("submitPti nested writes through the real Prisma client", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  let templateId: string;
  let sections: PtiChecklistSectionDef[];
  /** The non-critical item today's grid marks Fail; non-critical so the
   *  defect severity stays NeedsRepair and the rig is not grounded (a critical
   *  Fail is forced to OutOfService by validatePtiItemsAgainstTemplate). */
  let failSection = "";
  let failItem = "";

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `PTI ${RUN}`]
    );
    await prisma.truck.create({
      data: {
        id: TRUCK_ID,
        orgId: ORG_ID,
        unitNumber: `T-${RUN.slice(-8)}`,
        status: "Active",
      },
    });
    await prisma.driver.create({
      data: {
        id: DRIVER_ID,
        orgId: ORG_ID,
        name: "Test Driver",
        status: "Active",
        trailerType: "Open",
        truckId: TRUCK_ID,
      },
    });
    const template = await prisma.$transaction((tx) =>
      ensureActivePtiTemplate(ORG_ID, "CarHaulTruck", tx)
    );
    templateId = template.id;
    sections = template.sections as unknown as PtiChecklistSectionDef[];
    for (const section of sections) {
      for (const item of section.items) {
        if (!item.critical && failSection === "") {
          failSection = section.key;
          failItem = item.key;
        }
      }
    }
    expect(failSection).not.toBe("");
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  });

  function templateItemCount(): number {
    return sections.reduce((sum, section) => sum + section.items.length, 0);
  }

  function items(): PtiItemInput[] {
    return sections.flatMap((section) =>
      section.items.map((item) =>
        section.key === failSection && item.key === failItem
          ? {
              sectionKey: section.key,
              itemKey: item.key,
              result: "Fail" as const,
              note: "Slow seep at the fitting",
              severity: "NeedsRepair" as const,
            }
          : { sectionKey: section.key, itemKey: item.key, result: "Pass" as const }
      )
    );
  }

  function input(overrides: Partial<PtiSubmitInput> = {}): PtiSubmitInput {
    return {
      clientMutationId: `cmid-${randomUUID().slice(0, 12)}`,
      templateId,
      reportContext: { purpose: "newDefect" },
      type: "PreTrip",
      truckId: TRUCK_ID,
      trailerId: null,
      tripId: null,
      odometer: 412_800,
      startedAt: new Date(Date.now() - 20 * 60_000),
      completedAt: new Date(Date.now() - 10 * 60_000),
      shiftDateOverride: null,
      timeZone: "UTC",
      items: items(),
      priorReview: null,
      zoneTimings: [
        {
          zoneKey: sections[0].key,
          enteredAt: new Date(Date.now() - 20 * 60_000).toISOString(),
          clearedAt: new Date(Date.now() - 19 * 60_000).toISOString(),
        },
      ],
      signatureKey: `documents/pti/${ORG_ID}/2026/09/${randomUUID()}-pti-signature.png`,
      photos: [{ sectionKey: failSection, itemKey: failItem, clientMutationId: `cmid-photo-${randomUUID()}`, fileKey: `documents/pti/${ORG_ID}/2026/09/${randomUUID()}-defect.jpg` }],
      lat: 41.87,
      lng: -87.62,
      ip: "203.0.113.9",
      userAgent: "Haulspan/2609.09.1",
      ...overrides,
    };
  }

  it("writes the inspection, every PtiItemResult and the PtiDefect rows: the whole grid lands with the org on every child row", async () => {
    const submitted = input();
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replayed).toBe(false);

    const row = await prisma.ptiInspection.findFirstOrThrow({
      where: { orgId: ORG_ID, clientMutationId: submitted.clientMutationId },
      select: {
        id: true,
        orgId: true,
        hasDefects: true,
        safeToOperate: true,
        status: true,
        signatureKey: true,
        photos: { select: { orgId: true, inspectionId: true, sectionKey: true, itemKey: true, fileKey: true, clientMutationId: true } },
        items: { select: { orgId: true, inspectionId: true, result: true } },
        defects: {
          select: { orgId: true, inspectionId: true, sectionKey: true, itemKey: true, severity: true, note: true },
        },
      },
    });

    // Row counts: the whole answered grid persists, not only the failures.
    expect(row.items).toHaveLength(templateItemCount());
    expect(row.defects).toHaveLength(1);
    expect(row.photos).toEqual([{ ...submitted.photos![0], orgId: ORG_ID, inspectionId: row.id }]);

    // Tenancy: these rows are RLS-scoped by orgId, so every child must carry
    // the org Prisma derived from the composite parent key.
    for (const item of row.items) {
      expect(item.orgId).toBe(ORG_ID);
      expect(item.inspectionId).toBe(row.id);
    }
    expect(row.defects[0].orgId).toBe(ORG_ID);
    expect(row.defects[0].inspectionId).toBe(row.id);
    expect(row.defects[0].sectionKey).toBe(failSection);
    expect(row.defects[0].itemKey).toBe(failItem);
    expect(row.defects[0].severity).toBe("NeedsRepair");
    expect(row.defects[0].note).toBe("Slow seep at the fitting");

    // Server-derived safety fields (C-2).
    expect(row.hasDefects).toBe(true);
    expect(row.safeToOperate).toBe(true);
    expect(row.status).toBe("Completed");
    expect(row.signatureKey).toBe(submitted.signatureKey);
    expect(row.items.filter((i) => i.result === "Fail")).toHaveLength(1);

    // The rig is NOT grounded by a NeedsRepair defect.
    const truck = await prisma.truck.findUniqueOrThrow({ where: { id: TRUCK_ID } });
    expect(truck.status).toBe("Active");
  });

  it("a replay of the same clientMutationId returns the same inspection and writes no second row", async () => {
    const submitted = input();
    const first = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    const second = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.inspection.id).toBe(first.inspection.id);

    const count = await prisma.ptiInspection.count({
      where: { orgId: ORG_ID, clientMutationId: submitted.clientMutationId },
    });
    expect(count).toBe(1);
    const itemCount = await prisma.ptiItemResult.count({
      where: { orgId: ORG_ID, inspectionId: first.inspection.id },
    });
    expect(itemCount).toBe(templateItemCount());
  });

  it("two concurrent submits of the same clientMutationId leave exactly one inspection (C-7, the advisory lock against a real Postgres)", async () => {
    // The offline outbox can fire the same queued submit twice (an app restart
    // mid-flight). takeAdvisoryXactLock serializes them for the rest of the
    // transaction; the loser must then SEE the winner's committed row under
    // READ COMMITTED and replay it rather than double-book the shift.
    const submitted = input();
    const [first, second] = await Promise.all([
      prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx)),
      prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx)),
    ]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.inspection.id).toBe(first.inspection.id);
    // Exactly one of the pair wrote; the other replayed. Which one won is a
    // race, so assert the SET, not an order.
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);

    const count = await prisma.ptiInspection.count({
      where: { orgId: ORG_ID, clientMutationId: submitted.clientMutationId },
    });
    expect(count).toBe(1);
    const itemCount = await prisma.ptiItemResult.count({
      where: { orgId: ORG_ID, inspectionId: first.inspection.id },
    });
    expect(itemCount).toBe(templateItemCount());
  });

  it("attaching an evidence photo to a submitted inspection persists a PtiPhoto carrying the org", async () => {
    // The photo path could never run in production either: it requires an
    // inspection row, and none existed. PtiPhoto reaches its parent through
    // the same composite [orgId, inspectionId] relation, but this create is
    // TOP-LEVEL (tx.ptiPhoto.create), where orgId is a required scalar, the
    // opposite of the nested rule. Proven here rather than reasoned about.
    const submitted = input();
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const attached = await prisma.$transaction((tx) =>
      addPtiPhoto(
        ACTOR,
        {
          inspectionId: result.inspection.id,
          sectionKey: failSection,
          itemKey: failItem,
          clientMutationId: `cmid-photo-${randomUUID().slice(0, 8)}`,
          fileKey: `documents/pti/${ORG_ID}/2026/09/${randomUUID()}-defect.jpg`,
        },
        tx
      )
    );
    expect(attached.ok).toBe(true);

    const photos = await prisma.ptiPhoto.findMany({
      where: { orgId: ORG_ID, inspectionId: result.inspection.id },
      select: { orgId: true, inspectionId: true, sectionKey: true, itemKey: true },
    });
    expect(photos).toHaveLength(2);
    expect(photos[0].orgId).toBe(ORG_ID);
    expect(photos[0].inspectionId).toBe(result.inspection.id);
    expect(photos[0].sectionKey).toBe(failSection);
    expect(photos[0].itemKey).toBe(failItem);
  });

  it("late queued photo upload replays the photo already persisted by initial submission", async () => {
    const submitted = input();
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const initialPhoto = submitted.photos![0];
    const replay = await prisma.$transaction((tx) => addPtiPhoto(ACTOR, {
      ...initialPhoto, inspectionId: result.inspection.id,
      fileKey: `documents/pti/${ORG_ID}/2026/09/unreferenced-retry.jpg`,
    }, tx));
    expect(replay).toMatchObject({ ok: true, replayed: true });
    const photos = await prisma.ptiPhoto.findMany({ where: { inspectionId: result.inspection.id } });
    expect(photos).toHaveLength(1);
    expect(photos[0].fileKey).toBe(initialPhoto.fileKey);
  });

  it("default-ON refuses missing evidence without creating any inspection", async () => {
    const submitted = input({ photos: [] });
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(result).toMatchObject({ ok: false, reason: "photo_required" });
    expect(await prisma.ptiInspection.count({ where: { orgId: ORG_ID, clientMutationId: submitted.clientMutationId } })).toBe(0);
  });

  it("fresh recovery returns exact persisted file keys only for the submitting driver", async () => {
    const submitted = input();
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(result.ok).toBe(true);
    const recovered = await prisma.$transaction((tx) => recoverPtiSubmit(ACTOR, submitted.clientMutationId, tx));
    expect(recovered?.referencedKeys).toEqual(new Set([submitted.signatureKey, submitted.photos![0].fileKey]));
    expect(await prisma.$transaction((tx) => recoverPtiSubmit({ ...ACTOR, driverId: "different_driver" }, submitted.clientMutationId, tx))).toBeNull();
  });

  it("explicit OFF accepts an older submission, then ON still permits its replay", async () => {
    const submitted = input({ photos: [] });
    const result = await prisma.$transaction(async (tx) => {
      await tx.orgConfig.create({ data: { orgId: ORG_ID, key: "pti.requireDefectPhoto", value: "false" } });
      const accepted = await submitPti(ACTOR, submitted, tx);
      await tx.orgConfig.delete({ where: { orgId_key: { orgId: ORG_ID, key: "pti.requireDefectPhoto" } } });
      return accepted;
    });
    expect(result.ok).toBe(true);
    const replay = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(replay).toMatchObject({ ok: true, replayed: true });
  });

  it("a transaction rollback removes the inspection AND nested evidence together", async () => {
    const submitted = input();
    await expect(prisma.$transaction(async (tx) => {
      const result = await submitPti(ACTOR, submitted, tx);
      expect(result.ok).toBe(true);
      throw new Error("forced rollback after evidence create");
    })).rejects.toThrow("forced rollback");
    expect(await prisma.ptiInspection.count({ where: { orgId: ORG_ID, clientMutationId: submitted.clientMutationId } })).toBe(0);
    expect(await prisma.ptiPhoto.count({ where: { orgId: ORG_ID, fileKey: submitted.photos![0].fileKey } })).toBe(0);
  });

  it("a 396.13 prior review against a real prior report writes its PtiPriorReview row in the same transaction", async () => {
    const prior = await prisma.ptiInspection.create({
      data: {
        orgId: ORG_ID,
        driverId: DRIVER_ID,
        templateId,
        truckId: TRUCK_ID,
        type: "PostTrip",
        shiftDate: new Date("2026-09-08T00:00:00.000Z"),
        startedAt: new Date("2026-09-08T12:00:00.000Z"),
        completedAt: new Date("2026-09-08T12:10:00.000Z"),
        durationSec: 600,
        hasDefects: true,
        safeToOperate: true,
        status: "Completed",
        clientMutationId: `cmid-prior-${randomUUID().slice(0, 8)}`,
      },
      select: { id: true },
    });
    const priorDefect = await prisma.ptiDefect.create({
      data: {
        orgId: ORG_ID,
        inspectionId: prior.id,
        sectionKey: failSection,
        itemKey: failItem,
        severity: "NeedsRepair",
        note: "Seep noted on the post-trip",
      },
      select: { id: true },
    });

    const submitted = input({
      priorReview: {
        inspectionId: prior.id,
        dispositions: [{ defectId: priorDefect.id, disposition: "StillPresent" }],
      },
    });
    const result = await prisma.$transaction((tx) => submitPti(ACTOR, submitted, tx));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const review = await prisma.ptiPriorReview.findFirstOrThrow({
      where: { orgId: ORG_ID, inspectionId: result.inspection.id },
      select: {
        orgId: true,
        priorInspectionId: true,
        driverId: true,
        signatureKey: true,
        dispositions: true,
      },
    });
    expect(review.orgId).toBe(ORG_ID);
    expect(review.priorInspectionId).toBe(prior.id);
    expect(review.driverId).toBe(DRIVER_ID);
    expect(review.signatureKey).toBe(submitted.signatureKey);
    expect(review.dispositions).toEqual([
      { defectId: priorDefect.id, disposition: "StillPresent" },
    ]);
  });
});
