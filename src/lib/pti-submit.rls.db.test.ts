import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { submitPti, type PtiSubmitInput } from "@/lib/pti";
import { ensureActivePtiTemplate } from "@/lib/pti-seed";
import type { MobileContext } from "@/lib/mobile/context";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";
import type { PtiItemInput } from "@/lib/pti-validation";

/**
 * submitPti under the ROLE PRODUCTION ACTUALLY USES.
 *
 * pti-submit.db.test.ts connects as the owner (BYPASSRLS), so it proves the
 * Prisma nested-write shape and nothing about policy. Production connects as
 * rls_app (NOBYPASSRLS) and every PTI table carries FORCE RLS with
 * tenant_isolation USING/WITH CHECK ("orgId" = current_setting(
 * 'app.current_org', true)). PtiInspection/PtiItemResult/PtiDefect/
 * PtiPriorReview hold ZERO rows in production, so the first real submit after
 * this deploy is the first time these inserts ever meet that WITH CHECK — the
 * exact situation where a wrong assumption 500s the driver instead of a test.
 *
 * The transaction wrapper here mirrors src/lib/with-org.ts byte for byte (the
 * same parameterized set_config, the same 15s/5s budgets) because that is what
 * the route uses at src/app/api/mobile/v1/pti/route.ts.
 *
 * GATING: both URLs. DATABASE_URL (owner) seeds; RLS_APP_DATABASE_URL is the
 * NOBYPASSRLS role. CI supplies both to the vitest step (.github/workflows/
 * ci.yml), which is how rls-behavior-roadside.test.ts runs there. A local
 * docker gate database needs that workflow's "Bootstrap rls_app role" grants
 * applied once (the role owns nothing, so without them every query here fails
 * on permission, not on policy).
 */
const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const RUN = `ptirls-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_A = `orga-${RUN}`;
const ORG_B = `orgb-${RUN}`;
const DRIVER_ID = `driver-${RUN}`;
const TRUCK_ID = `truck-${RUN}`;

const ACTOR: MobileContext = {
  userId: `user-${RUN}`,
  email: "driver@example.com",
  orgId: ORG_A,
  role: "driver",
  driverId: DRIVER_ID,
};

/** Today's CarHaulTruck grid (the wave-3 exception-based pre-trip). Asserted as
 *  a literal so a silently truncated template cannot pass by agreeing with
 *  itself; change it in the same commit that changes the seed. */
const EXPECTED_ITEM_COUNT = 19;

describe.skipIf(!OWNER_URL || !APP_URL)(
  "submitPti through the NOBYPASSRLS app role (tenant_isolation WITH CHECK)",
  () => {
    let ownerPool: pg.Pool;
    let appPool: pg.Pool;
    let owner: PrismaClient;
    let app: PrismaClient;
    let templateId: string;
    let sections: PtiChecklistSectionDef[];
    let failSection = "";
    let failItem = "";

    /** with-org.ts's transaction, reproduced: SET LOCAL app.current_org inside
     *  the same interactive transaction the queries run on. */
    function withOrgApp<T>(
      orgId: string,
      fn: (tx: Prisma.TransactionClient) => Promise<T>
    ): Promise<T> {
      return app.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
          return fn(tx);
        },
        { timeout: 15_000, maxWait: 5_000 }
      );
    }

    beforeAll(async () => {
      ownerPool = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
      appPool = new pg.Pool({ connectionString: APP_URL, max: 4 });
      owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
      app = new PrismaClient({ adapter: new PrismaPg(appPool) });

      for (const [id, name] of [
        [ORG_A, `PTI RLS A ${RUN}`],
        [ORG_B, `PTI RLS B ${RUN}`],
      ]) {
        await owner.organization.create({ data: { id, name } });
      }
      await owner.truck.create({
        data: { id: TRUCK_ID, orgId: ORG_A, unitNumber: `T-${RUN.slice(-8)}`, status: "Active" },
      });
      await owner.driver.create({
        data: {
          id: DRIVER_ID,
          orgId: ORG_A,
          name: "Test Driver",
          status: "Active",
          trailerType: "Open",
          truckId: TRUCK_ID,
        },
      });
      const template = await owner.$transaction((tx) =>
        ensureActivePtiTemplate(ORG_A, "CarHaulTruck", tx)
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
      // FK order, owner-side (rls_app is not meant to clean up after itself).
      for (const org of [ORG_A, ORG_B]) {
        await owner?.ptiPriorReview.deleteMany({ where: { orgId: org } });
        await owner?.ptiDefect.deleteMany({ where: { orgId: org } });
        await owner?.ptiItemResult.deleteMany({ where: { orgId: org } });
        await owner?.ptiInspection.deleteMany({ where: { orgId: org } });
        await owner?.ptiChecklistTemplate.deleteMany({ where: { orgId: org } });
        await owner?.auditLog.deleteMany({ where: { orgId: org } });
        await owner?.driver.deleteMany({ where: { orgId: org } });
        await owner?.truck.deleteMany({ where: { orgId: org } });
        await owner?.organization.deleteMany({ where: { id: org } });
      }
      await app?.$disconnect();
      await owner?.$disconnect();
      await appPool?.end();
      await ownerPool?.end();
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
                note: "Seep at the fitting",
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
        type: "PreTrip",
        // Every fixture reports a photographed defect. Routine daily-cap
        // behavior has its own policy tests; this suite proves tenant RLS.
        reportContext: { purpose: "newDefect" },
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
        zoneTimings: null,
        signatureKey: `documents/pti/${ORG_A}/2026/09/${randomUUID()}-pti-signature.png`,
        photos: [{ sectionKey: failSection, itemKey: failItem, clientMutationId: `cmid-photo-${randomUUID()}`, fileKey: `documents/pti/${ORG_A}/2026/09/${randomUUID()}-defect.jpg` }],
        lat: 41.87,
        lng: -87.62,
        ip: "203.0.113.9",
        userAgent: "Haulspan/2609.09.1",
        ...overrides,
      };
    }

    it("accepts the inspection, every item row and the defect row under rls_app with the GUC set to the actor's org", async () => {
      expect(templateItemCount()).toBe(EXPECTED_ITEM_COUNT);
      const submitted = input();
      const result = await withOrgApp(ORG_A, (tx) => submitPti(ACTOR, submitted, tx));
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(result.replayed).toBe(false);

      // Read back through the SAME role, not the owner: a row the app cannot
      // read afterwards is as broken as one it could not write.
      const row = await withOrgApp(ORG_A, (tx) =>
        tx.ptiInspection.findFirstOrThrow({
          where: { orgId: ORG_A, clientMutationId: submitted.clientMutationId },
          select: {
            id: true,
            orgId: true,
            hasDefects: true,
            safeToOperate: true,
            status: true,
            items: { select: { orgId: true, inspectionId: true, result: true } },
            defects: { select: { orgId: true, inspectionId: true, sectionKey: true, severity: true } },
            photos: { select: { orgId: true, inspectionId: true, sectionKey: true, itemKey: true, fileKey: true, clientMutationId: true } },
          },
        })
      );
      expect(row.orgId).toBe(ORG_A);
      expect(row.items).toHaveLength(EXPECTED_ITEM_COUNT);
      expect(row.defects).toHaveLength(1);
      expect(row.photos).toEqual([{ ...submitted.photos![0], orgId: ORG_A, inspectionId: row.id }]);
      for (const item of row.items) {
        expect(item.orgId).toBe(ORG_A);
        expect(item.inspectionId).toBe(row.id);
      }
      expect(row.defects[0].orgId).toBe(ORG_A);
      expect(row.defects[0].sectionKey).toBe(failSection);
      expect(row.hasDefects).toBe(true);
      expect(row.safeToOperate).toBe(true);
      expect(row.status).toBe("Completed");

      // logAction is fail-open behind a savepoint, so an AuditLog refused by
      // RLS would vanish without reddening anything else. Prove it landed.
      const audit = await owner.auditLog.findMany({
        where: { orgId: ORG_A, entityId: row.id, action: "pti.submit" },
        select: { id: true },
      });
      expect(audit).toHaveLength(1);
    });

    it("accepts the 396.13 PtiPriorReview row written in the same rls_app transaction", async () => {
      const prior = await owner.ptiInspection.create({
        data: {
          orgId: ORG_A,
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
      const priorDefect = await owner.ptiDefect.create({
        data: {
          orgId: ORG_A,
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
      const result = await withOrgApp(ORG_A, (tx) => submitPti(ACTOR, submitted, tx));
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;

      const review = await withOrgApp(ORG_A, (tx) =>
        tx.ptiPriorReview.findFirstOrThrow({
          where: { orgId: ORG_A, inspectionId: result.inspection.id },
          select: { orgId: true, priorInspectionId: true, driverId: true },
        })
      );
      expect(review).toEqual({
        orgId: ORG_A,
        priorInspectionId: prior.id,
        driverId: DRIVER_ID,
      });
    });

    it("writes nothing when the transaction's GUC names a different org than the actor", async () => {
      const submitted = input();
      const result = await withOrgApp(ORG_B, (tx) => submitPti(ACTOR, submitted, tx));
      // Deny-by-default bites on the READ half first: org A's template is
      // invisible under org B's GUC, so the submit fails closed before any
      // insert is attempted. Recorded as the observed behaviour, not assumed.
      expect(result).toEqual({ ok: false, reason: "template_not_found" });
      const written = await owner.ptiInspection.count({
        where: { clientMutationId: submitted.clientMutationId },
      });
      expect(written).toBe(0);
    });

    it("refuses the submit's exact insert shape when it is attributed to another org (WITH CHECK, 42501)", async () => {
      // The read half cannot reach the write half above, so the WITH CHECK
      // half is proven directly: the same parent + nested items + defects
      // literal submitPti writes, attributed to org A under org B's GUC.
      const clientMutationId = `cmid-cross-${randomUUID().slice(0, 8)}`;
      const attempt = withOrgApp(ORG_B, (tx) =>
        tx.ptiInspection.create({
          data: {
            orgId: ORG_A,
            driverId: DRIVER_ID,
            templateId,
            truckId: TRUCK_ID,
            type: "PreTrip",
            shiftDate: new Date("2026-09-09T00:00:00.000Z"),
            startedAt: new Date("2026-09-09T12:00:00.000Z"),
            completedAt: new Date("2026-09-09T12:10:00.000Z"),
            durationSec: 600,
            hasDefects: true,
            safeToOperate: true,
            status: "Completed",
            clientMutationId,
            items: {
              create: [{ sectionKey: failSection, itemKey: failItem, result: "Fail" as const }],
            },
            defects: {
              create: [{ sectionKey: failSection, itemKey: failItem, severity: "NeedsRepair" as const }],
            },
          },
          select: { id: true },
        })
      );
      const error = await attempt.then(
        () => null,
        (e: unknown) => e as { name?: string; cause?: { code?: string; message?: string } }
      );
      // MEASURED shape (Prisma 7 + adapter-pg): a DriverAdapterError whose
      // `cause` carries PostgreSQL's own SQLSTATE and message. Asserting the
      // SQLSTATE, not a substring, so a different refusal (a missing GRANT,
      // 42501's neighbour 42P01) cannot pass as tenant isolation.
      expect(error?.name).toBe("DriverAdapterError");
      expect(error?.cause?.code).toBe("42501");
      expect(error?.cause?.message).toBe(
        'new row violates row-level security policy for table "PtiInspection"'
      );

      const written = await owner.ptiInspection.count({ where: { clientMutationId } });
      expect(written).toBe(0);
    });

    it("hides org A's inspection, items and defects from a session scoped to org B", async () => {
      const submitted = input();
      const result = await withOrgApp(ORG_A, (tx) => submitPti(ACTOR, submitted, tx));
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;

      const seenByB = await withOrgApp(ORG_B, async (tx) => ({
        inspection: await tx.ptiInspection.findFirst({ where: { id: result.inspection.id } }),
        items: await tx.ptiItemResult.count({ where: { inspectionId: result.inspection.id } }),
        defects: await tx.ptiDefect.count({ where: { inspectionId: result.inspection.id } }),
      }));
      expect(seenByB).toEqual({ inspection: null, items: 0, defects: 0 });

      // The owner (BYPASSRLS) still sees them: the rows exist, they are hidden.
      expect(
        await owner.ptiItemResult.count({ where: { inspectionId: result.inspection.id } })
      ).toBe(EXPECTED_ITEM_COUNT);
    });
  }
);
