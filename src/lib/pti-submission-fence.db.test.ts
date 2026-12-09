import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import type { MobileContext } from "@/lib/mobile/context";
import { submitPti, type PtiSubmitInput } from "@/lib/pti";
import { reopenPtiSubmission } from "@/lib/pti-submission-fence";

const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const RUN = `pti-fence-${process.pid}-${Date.now()}-${randomUUID().slice(0, 6)}`;
const ORG_A = `orga-${RUN}`;
const ORG_B = `orgb-${RUN}`;
const ACTOR: MobileContext = { userId: `user-${RUN}`, email: "driver@example.com", role: "driver", orgId: ORG_A, driverId: `driver-a-${RUN}` };
const OTHER_DRIVER: MobileContext = { ...ACTOR, userId: `other-user-${RUN}`, driverId: `driver-b-${RUN}` };
const OTHER_ORG: MobileContext = { ...ACTOR, orgId: ORG_B, driverId: `driver-c-${RUN}` };

describe.skipIf(!OWNER_URL || !APP_URL)("PTI durable reopen fence on real PostgreSQL + rls_app", () => {
  let ownerPool: pg.Pool;
  let appPool: pg.Pool;
  let owner: PrismaClient;
  let app: PrismaClient;

  const truckId = (actor: MobileContext) => `truck-${actor.driverId}`;
  const templateId = (actor: MobileContext) => `template-${actor.orgId}`;
  const withActor = <T>(actor: MobileContext, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${actor.orgId}, true)`;
      return fn(tx);
    }, { timeout: 15_000, maxWait: 5_000 });

  beforeAll(async () => {
    ownerPool = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
    appPool = new pg.Pool({ connectionString: APP_URL, max: 4, application_name: RUN });
    owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
    app = new PrismaClient({ adapter: new PrismaPg(appPool) });
    for (const orgId of [ORG_A, ORG_B]) {
      await owner.organization.create({ data: { id: orgId, name: RUN } });
      await owner.ptiChecklistTemplate.create({ data: {
        id: `template-${orgId}`, orgId, equipmentType: "CarHaulTruck", name: "Fence test", sections: [{ key: "engine", label: "Engine", items: [{ key: "oil", label: "Oil", critical: false }] }],
      } });
    }
    for (const actor of [ACTOR, OTHER_DRIVER, OTHER_ORG]) {
      await owner.truck.create({ data: { id: truckId(actor), orgId: actor.orgId, unitNumber: truckId(actor), status: "Active" } });
      await owner.driver.create({ data: { id: actor.driverId!, orgId: actor.orgId, name: "Fence test driver", status: "Active", trailerType: "Open", truckId: truckId(actor) } });
    }
  });

  afterAll(async () => {
    const where = { orgId: { in: [ORG_A, ORG_B] } };
    await owner?.ptiSubmissionFence.deleteMany({ where });
    await owner?.ptiInspection.deleteMany({ where });
    await owner?.ptiChecklistTemplate.deleteMany({ where });
    await owner?.auditLog.deleteMany({ where });
    await owner?.driver.deleteMany({ where });
    await owner?.truck.deleteMany({ where });
    await owner?.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_B] } } });
    await app?.$disconnect(); await owner?.$disconnect();
    await appPool?.end(); await ownerPool?.end();
  });

  function input(actor = ACTOR): PtiSubmitInput {
    return {
      clientMutationId: `submission-${randomUUID()}`, templateId: templateId(actor), type: "PreTrip",
      reportContext: { purpose: "afterRepair" },
      truckId: truckId(actor), trailerId: null, tripId: null, odometer: null,
      startedAt: new Date(Date.now() - 60_000), completedAt: new Date(), shiftDateOverride: null, timeZone: "UTC",
      items: [{ sectionKey: "engine", itemKey: "oil", result: "Pass" }], priorReview: null, zoneTimings: null,
      signatureKey: `documents/pti/${actor.orgId}/${randomUUID()}.png`,
      photos: [{ sectionKey: "engine", itemKey: "oil", clientMutationId: `photo-${randomUUID()}`, fileKey: `documents/pti/${actor.orgId}/${randomUUID()}.jpg` }],
      lat: null, lng: null, ip: null, userAgent: null,
    };
  }

  async function expectWaitingSubmitLock() {
    await vi.waitFor(async () => {
      const waiting = await ownerPool.query<{ count: string }>(`
        SELECT count(*)::text FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND NOT l.granted AND a.application_name = $1`, [RUN]);
      expect(Number(waiting.rows[0].count)).toBeGreaterThan(0);
    }, { timeout: 3000, interval: 20 });
  }

  it("fence first blocks a delayed old upload, while its replacement can submit", async () => {
    const old = input();
    const reopened = await withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx));
    expect(reopened).toMatchObject({ ok: true, inspection: null, photos: [] });
    if (!reopened.ok || !reopened.replacementClientMutationId) throw new Error("Missing replacement");
    expect(await withActor(ACTOR, (tx) => submitPti(ACTOR, old, tx))).toEqual({ ok: false, reason: "submission_superseded" });
    expect(await owner.ptiInspection.count({ where: { orgId: ORG_A, clientMutationId: old.clientMutationId } })).toBe(0);
    const replacement = await withActor(ACTOR, (tx) => submitPti(ACTOR, { ...old, clientMutationId: reopened.replacementClientMutationId! }, tx));
    expect(replacement).toMatchObject({ ok: true, replayed: false });
  });

  it("repeated and concurrent reopen requests return one stable persisted replacement", async () => {
    const old = input();
    const [first, second] = await Promise.all([
      withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx)),
      withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx)),
    ]);
    expect(first).toEqual(second);
    expect(await withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx))).toEqual(first);
    expect(await owner.ptiSubmissionFence.count({ where: { orgId: ORG_A, driverId: ACTOR.driverId!, clientMutationId: old.clientMutationId } })).toBe(1);
    const fence = await owner.ptiSubmissionFence.findUniqueOrThrow({ where: { orgId_driverId_clientMutationId: { orgId: ORG_A, driverId: ACTOR.driverId!, clientMutationId: old.clientMutationId } } });
    expect(await owner.auditLog.count({ where: { orgId: ORG_A, entityId: fence.id, action: "pti.submission.reopen" } })).toBe(1);
  });

  it("rolls back a new fence when its critical audit cannot be written", async () => {
    const old = input();
    await expect(withActor(ACTOR, async (tx) => {
      const auditWrite = vi.spyOn(tx.auditLog, "create").mockImplementation(() => { throw new Error("Injected audit unavailable"); });
      try { return await reopenPtiSubmission(ACTOR, old.clientMutationId, tx); }
      finally { auditWrite.mockRestore(); }
    })).rejects.toMatchObject({ name: "CriticalAuditError", action: "pti.submission.reopen" });
    expect(await owner.ptiSubmissionFence.count({ where: { orgId: ORG_A, clientMutationId: old.clientMutationId } })).toBe(0);
  });

  it("submit first makes reopen wait for COMMIT, then return the accepted report and actual photo receipts", async () => {
    const old = input();
    let signalWritten!: () => void;
    let releaseCommit!: () => void;
    const written = new Promise<void>((resolve) => { signalWritten = resolve; });
    const commit = new Promise<void>((resolve) => { releaseCommit = resolve; });
    const pendingSubmit = withActor(ACTOR, async (tx) => {
      const result = await submitPti(ACTOR, old, tx);
      if (!result.ok) throw new Error(`Unexpected submit refusal: ${result.reason}`);
      await tx.ptiPhoto.create({ data: { orgId: ACTOR.orgId, inspectionId: result.inspection.id, fileKey: "legacy-unkeyed-photo", clientMutationId: null } });
      signalWritten();
      await commit;
      return result;
    });
    await written;
    let resolved = false;
    const pendingReopen = withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx)).then((result) => { resolved = true; return result; });
    try {
      await expectWaitingSubmitLock();
      expect(resolved).toBe(false);
      releaseCommit();
      const [submitted, reopened] = await Promise.all([pendingSubmit, pendingReopen]);
      expect(reopened).toMatchObject({ ok: true, inspection: submitted.inspection, replacementClientMutationId: null });
      if (!reopened.ok) throw new Error("Reopen refused");
      const stored = await owner.ptiPhoto.findFirstOrThrow({ where: { inspectionId: submitted.inspection.id, clientMutationId: old.photos![0].clientMutationId } });
      expect(reopened.photos).toEqual([{ id: stored.id, clientMutationId: stored.clientMutationId }]);
      expect(await owner.ptiSubmissionFence.count({ where: { orgId: ORG_A, clientMutationId: old.clientMutationId } })).toBe(0);
    } finally {
      releaseCommit();
      await Promise.allSettled([pendingSubmit, pendingReopen]);
    }
  });

  it("a pending reopen fence makes an old submit wait and then refuse after the fence commits", async () => {
    const old = input();
    let signalFenced!: () => void;
    let releaseCommit!: () => void;
    const fenced = new Promise<void>((resolve) => { signalFenced = resolve; });
    const commit = new Promise<void>((resolve) => { releaseCommit = resolve; });
    const pendingReopen = withActor(ACTOR, async (tx) => {
      const result = await reopenPtiSubmission(ACTOR, old.clientMutationId, tx);
      signalFenced(); await commit; return result;
    });
    await fenced;
    let resolved = false;
    const pendingSubmit = withActor(ACTOR, (tx) => submitPti(ACTOR, old, tx)).then((result) => { resolved = true; return result; });
    try {
      await expectWaitingSubmitLock(); expect(resolved).toBe(false);
      releaseCommit();
      expect(await pendingSubmit).toEqual({ ok: false, reason: "submission_superseded" });
      await pendingReopen;
    } finally {
      releaseCommit(); await Promise.allSettled([pendingSubmit, pendingReopen]);
    }
  });

  it("another driver's fence cannot cancel or disclose the victim's same-ID submission", async () => {
    const old = input();
    const otherFence = await withActor(OTHER_DRIVER, (tx) => reopenPtiSubmission(OTHER_DRIVER, old.clientMutationId, tx));
    const victim = await withActor(ACTOR, (tx) => submitPti(ACTOR, old, tx));
    expect(victim).toMatchObject({ ok: true, replayed: false });
    const otherReplay = await withActor(OTHER_DRIVER, (tx) => reopenPtiSubmission(OTHER_DRIVER, old.clientMutationId, tx));
    expect(otherReplay).toEqual(otherFence);
    expect(otherReplay).toMatchObject({ inspection: null, photos: [] });
    expect(await withActor(OTHER_ORG, (tx) => reopenPtiSubmission(OTHER_ORG, old.clientMutationId, tx))).toMatchObject({ ok: true, inspection: null, photos: [] });
  });

  it("RLS hides other-org fences and refuses cross-org fence writes", async () => {
    const old = input();
    await withActor(ACTOR, (tx) => reopenPtiSubmission(ACTOR, old.clientMutationId, tx));
    expect(await withActor(OTHER_ORG, (tx) => tx.ptiSubmissionFence.count({ where: { orgId: ORG_A } }))).toBe(0);
    await expect(withActor(OTHER_ORG, (tx) => tx.ptiSubmissionFence.create({ data: { orgId: ORG_A, driverId: ACTOR.driverId!, clientMutationId: `forged-${randomUUID()}`, replacementClientMutationId: `replacement-${randomUUID()}` } }))).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("runtime can append/read fences but cannot update, delete or truncate them", async () => {
    const grants = await ownerPool.query<{ privilege: string; allowed: boolean }>(`
      SELECT privilege, has_table_privilege('rls_app', 'public."PtiSubmissionFence"', privilege) AS allowed
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS privilege`);
    expect(Object.fromEntries(grants.rows.map((row) => [row.privilege, row.allowed]))).toEqual({ SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false });
    await expect(withActor(ACTOR, (tx) => tx.ptiSubmissionFence.deleteMany({ where: { orgId: ORG_A } }))).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});
