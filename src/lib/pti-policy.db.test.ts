import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { submitPti, voidPti, type PtiSubmitInput } from "./pti";
import { archivePtiReport } from "./pti-report-read";
import { getPtiTransitionGate, readPtiOccurrence } from "./pti-policy";
import { DEFAULT_PTI_POLICY } from "./pti-policy-contract";
import type { MobileContext } from "./mobile/context";
import { lockLoadDriverRowsTx } from "./p6/load-update-guard";
import { takePtiSettingsLock } from "./pti-settings";
import { capturePtiOperationPhase, parsePtiOperationContext } from "./pti-operation-context";
import { getPtiOperationTasks } from "./pti-operation-tasks";
import { authorizePtiException } from "./pti-office-exceptions";
import { deleteLoadsWithP6Mirrors } from "../../tests/helpers/p6-cleanup";
import { assignedPtiEquipment, resolveSelectedPtiEquipment } from "./pti-equipment";

const OWNER_URL = process.env.DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const run = `pti-policy-${randomUUID()}`;
const orgId = `org-${run}`;
const driverId = `driver-${run}`;
const truckId = `truck-${run}`;
const trailerId = `trailer-${run}`;
const templateId = `template-${run}`;
const actor: MobileContext = { orgId, driverId, role: "driver", userId: `user-${run}`, email: "pti-test@example.test" };

describe.skipIf(!OWNER_URL || !APP_URL).sequential("PTI occurrence authority on PostgreSQL", () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let ownerPool: pg.Pool;
  let appPool: pg.Pool;
  let acceptedId: string;
  const withActor = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => app.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
    return fn(tx);
  }, { timeout: 15_000, maxWait: 10_000 });
  function input(overrides: Partial<PtiSubmitInput> = {}): PtiSubmitInput {
    const now = new Date();
    return {
      clientMutationId: `pti-${randomUUID()}`, templateId, type: "PreTrip", truckId, trailerId: null, tripId: null,
      odometer: null, startedAt: new Date(now.getTime() - 60_000), completedAt: now, clientSignedAt: now,
      shiftDateOverride: null, timeZone: "UTC", items: [{ sectionKey: "engine", itemKey: "oil", result: "Pass" }], priorReview: null, zoneTimings: null,
      signatureKey: `documents/pti/${orgId}/signature-${randomUUID()}.png`, photos: [], lat: 40, lng: -73, ip: null, userAgent: null,
      reportContext: { purpose: "routine" }, locationEvidence: { status: "captured", capturedAt: now.toISOString(), accuracy: 20 }, ...overrides,
    };
  }
  beforeAll(async () => {
    ownerPool = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
    appPool = new pg.Pool({ connectionString: APP_URL, max: 4 });
    owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
    app = new PrismaClient({ adapter: new PrismaPg(appPool) });
    await owner.organization.create({ data: { id: orgId, name: run } });
    await owner.truck.create({ data: { id: truckId, orgId, unitNumber: run, status: "Active" } });
    await owner.trailer.create({ data: { id: trailerId, orgId, unitNumber: run, status: "Active", trailerType: "CarHauler", nominalVehicleCapacity: 7 } });
    await owner.driver.create({ data: { id: driverId, orgId, name: run, status: "Active", truckId, trailerType: "Open" } });
    await owner.ptiChecklistTemplate.create({ data: { id: templateId, orgId, name: run, equipmentType: "CarHaulTruck", sections: [{ key: "engine", label: "Engine", items: [{ key: "oil", label: "Oil level", critical: false }] }] } });
  });
  afterAll(async () => {
    await owner?.ptiPolicyException.deleteMany({ where: { orgId } });
    await owner?.ptiInspection.deleteMany({ where: { orgId } });
    await owner?.auditLog.deleteMany({ where: { orgId } });
    await owner?.ptiChecklistTemplate.deleteMany({ where: { orgId } });
    if (owner) await deleteLoadsWithP6Mirrors(owner, orgId);
    await owner?.driver.deleteMany({ where: { orgId } });
    await owner?.truck.deleteMany({ where: { orgId } });
    await owner?.trailer.deleteMany({ where: { orgId } });
    await owner?.organization.deleteMany({ where: { id: orgId } });
    await app?.$disconnect(); await owner?.$disconnect(); await appPool?.end(); await ownerPool?.end();
  });
  it("accepts exactly one of two concurrent fresh request IDs for the same driver/rig/day", async () => {
    const results = await Promise.all([withActor((tx) => submitPti(actor, input(), tx)), withActor((tx) => submitPti(actor, input(), tx))]);
    const accepted = results.find((result) => result.ok);
    if (!accepted?.ok) throw new Error("Neither concurrent report was accepted");
    acceptedId = accepted.inspection.id;
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, reason: "occurrence_completed", inspectionId: acceptedId });
    expect(await owner.ptiInspection.count({ where: { orgId } })).toBe(1);
  });
  it("archive preserves both scheduled completion and the signed report", async () => {
    expect(await withActor((tx) => archivePtiReport(actor, acceptedId, true, tx))).toBe(true);
    const todayOption = { id: "direct:rig", truckId, trailerId: null, truckUnitNumber: "Fixture truck", label: "Your rig", templateId };
    const occurrence = await withActor((tx) => readPtiOccurrence(actor, todayOption, DEFAULT_PTI_POLICY, new Date(), { purpose: "routine" }, tx));
    expect(occurrence.inspectionId).toBe(acceptedId);
    expect(await withActor((tx) => submitPti(actor, input(), tx))).toEqual({ ok: false, reason: "occurrence_completed", inspectionId: acceptedId });
    const row = await owner.ptiInspection.findUniqueOrThrow({ where: { id: acceptedId } });
    expect(row.archivedAt).not.toBeNull(); expect(row.status).toBe("Completed"); expect(row.signatureKey).toContain("signature-");
  });
  it("changing trailer creates a distinct rig occurrence", async () => {
    await owner.driver.update({ where: { id: driverId }, data: { trailerId } });
    expect(await withActor((tx) => submitPti(actor, input({ trailerId }), tx))).toMatchObject({ ok: true });
    await owner.driver.update({ where: { id: driverId }, data: { trailerId: null } });
  });
  it("a reasoned void frees the routine slot without deleting history", async () => {
    expect(await withActor((tx) => voidPti(orgId, acceptedId, "Wrong odometer; corrected report required", tx))).toEqual({ ok: true });
    expect(await withActor((tx) => submitPti(actor, input(), tx))).toMatchObject({ ok: true });
    expect((await owner.ptiInspection.findUniqueOrThrow({ where: { id: acceptedId } })).status).toBe("Voided");
  });
  it("a supplemental defect report remains possible after the routine report", async () => {
    const report = input({ reportContext: { purpose: "newDefect" }, items: [{ sectionKey: "engine", itemKey: "oil", result: "Fail", severity: "NeedsRepair", note: "New leak after the completed routine report" }], photos: [{ sectionKey: "engine", itemKey: "oil", clientMutationId: `photo-${randomUUID()}`, fileKey: `documents/pti/${orgId}/defect.jpg` }] });
    expect(await withActor((tx) => submitPti(actor, report, tx))).toMatchObject({ ok: true });
  });
  it("rejects future actual completion despite a valid display-day override", async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 86_400_000);
    expect(await withActor((tx) => submitPti(actor, input({ reportContext: { purpose: "afterRepair" }, completedAt: future, clientSignedAt: now, shiftDateOverride: new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`) }), tx))).toEqual({ ok: false, reason: "invalid_shift_date" });
  });
  it("rejects current GPS signing used to authenticate another day's completion", async () => {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 86_400_000);
    expect(await withActor((tx) => submitPti(actor, input({ reportContext: { purpose: "afterRepair" }, startedAt: new Date(yesterday.getTime() - 60_000), completedAt: yesterday, clientSignedAt: now }), tx))).toEqual({ ok: false, reason: "invalid_shift_date" });
  });
  it("serializes a real Driver-first work transaction and a report without the Driver/settings deadlock", async () => {
    let releaseDriverHeld!: () => void;
    const driverHeld = new Promise<void>((resolve) => { releaseDriverHeld = resolve; });
    const label = `lock-${run}`;
    const work = withActor(async (tx) => {
      await lockLoadDriverRowsTx(tx, orgId, [driverId]);
      releaseDriverHeld();
      let observed = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await owner.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = ${label} AND wait_event_type = 'Lock') AS waiting`;
        if (waiting[0]?.waiting) { observed = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(observed).toBe(true);
      await takePtiSettingsLock(tx, orgId);
    });
    await driverHeld;
    const report = withActor(async (tx) => {
      await tx.$executeRaw`SELECT set_config('application_name', ${label}, true)`;
      return submitPti(actor, input({ reportContext: { purpose: "afterRepair" } }), tx);
    });
    const [, result] = await Promise.all([work, report]);
    expect(result).toMatchObject({ ok: true });
  });
  it("retains original-rig unloading debt after reassignment and resolves only its exact office exception", async () => {
    const loadId = `load-${run}`;
    const replacementTruckId = `replacement-${run}`;
    const operation = { kind: "load" as const, id: loadId };
    const policy = { ...DEFAULT_PTI_POLICY, requirement: "required" as const, afterUnloading: true };
    await owner.orgConfig.create({ data: { orgId, key: "pti.policy", value: JSON.stringify(policy) } });
    await owner.truck.create({ data: { id: replacementTruckId, orgId, unitNumber: replacementTruckId, status: "Active" } });
    await owner.load.create({ data: { id: loadId, orgId, driverId, truckId, origin: "Fixture origin", destination: "Fixture destination", customerName: run } });
    const arrival = new Date();
    await owner.loadWorkflow.create({ data: { orgId, loadId, driverId, state: "PickupArrived", pickupArrivedAt: arrival } });
    const before = await withActor(async (tx) => {
      await lockLoadDriverRowsTx(tx, orgId, [driverId]);
      const context = await capturePtiOperationPhase(actor, { operation, phase: "beforeLoading", eventAt: arrival, context: null }, tx);
      await tx.loadWorkflow.update({ where: { loadId }, data: { ptiOperationContext: context } });
      return context;
    });
    await owner.driver.update({ where: { id: driverId }, data: { truckId: replacementTruckId } });
    await owner.load.update({ where: { id: loadId }, data: { truckId: replacementTruckId } });
    const after = await withActor(async (tx) => {
      await lockLoadDriverRowsTx(tx, orgId, [driverId]);
      const context = await capturePtiOperationPhase(actor, { operation, phase: "afterUnloading", eventAt: new Date(), context: before }, tx);
      await tx.loadWorkflow.update({ where: { loadId }, data: { state: "Completed", inTransitAt: arrival, completedAt: new Date(), ptiOperationContext: context } });
      return context;
    });
    expect(parsePtiOperationContext(after)?.afterUnloading?.truckId).toBe(truckId);
    const currentRig = [{ id: "replacement", truckId: replacementTruckId, trailerId: null, tripId: null }];
    const tasks = await withActor((tx) => getPtiOperationTasks(actor, currentRig, DEFAULT_PTI_POLICY, tx));
    expect(tasks).toEqual([expect.objectContaining({ truckId, equipmentId: null, officeExceptionRequired: true, operation })]);
    const reportContext = { purpose: "afterUnloading" as const, operation };
    expect(await withActor((tx) => submitPti(actor, input({ truckId: replacementTruckId, reportContext }), tx))).toEqual({ ok: false, reason: "invalid_report_context" });
    const exception = await withActor((tx) => authorizePtiException({ ...actor, role: "admin" }, { driverId, context: reportContext, reason: "Original rig transferred before driver could finish unloading inspection" }, tx));
    expect(exception).toMatchObject({ truckId, driverId, occurrenceKey: tasks[0]?.occurrenceKey });
    expect(await withActor((tx) => getPtiOperationTasks(actor, currentRig, DEFAULT_PTI_POLICY, tx))).toEqual([]);
    await owner.driver.update({ where: { id: driverId }, data: { truckId } });
  });
  it("refuses an out-of-service assigned rig even when an inspection is completed", async () => {
    await owner.truck.update({ where: { id: truckId }, data: { status: "OutOfService" } });
    try {
      const gate = await withActor((tx) => getPtiTransitionGate(actor, { phase: "work" }, tx));
      expect(gate).toMatchObject({ allowed: false, reason: "pti_equipment_unsafe" });
    } finally {
      await owner.truck.update({ where: { id: truckId }, data: { status: "Active" } });
    }
  });

  it("offers, captures and gates the current Direct rig after a pre-pickup rig change", async () => {
    const currentTruckId = `current-${run}`;
    const loadId = `rig-switch-${run}`;
    const operation = { kind: "load" as const, id: loadId };
    await owner.truck.create({ data: { id: currentTruckId, orgId, unitNumber: currentTruckId, status: "Active" } });
    await owner.load.create({ data: { id: loadId, orgId, driverId, truckId, origin: "Fixture pickup", destination: "Fixture delivery", customerName: run } });
    await owner.loadWorkflow.create({ data: { orgId, loadId, driverId, pickupArrivedAt: new Date() } });
    await owner.driver.update({ where: { id: driverId }, data: { truckId: currentTruckId } });
    const equipment = await withActor((tx) => assignedPtiEquipment(actor, tx));
    expect(equipment.map((option) => option.truckId)).toEqual([currentTruckId]);
    expect(await withActor((tx) => resolveSelectedPtiEquipment(actor, { truckId, trailerId: null, tripId: null }, tx))).toBeNull();
    const gate = () => withActor(async (tx) => {
      await lockLoadDriverRowsTx(tx, orgId, [driverId]);
      return getPtiTransitionGate(actor, { phase: "beforeLoading", operation }, tx);
    });
    expect(await gate()).toMatchObject({ allowed: false, reason: "pti_required" });
    expect(await withActor((tx) => submitPti(actor, input({ truckId: currentTruckId }), tx))).toMatchObject({ ok: true });
    expect(await gate()).toMatchObject({ allowed: true });
    const captured = await withActor(async (tx) => {
      await lockLoadDriverRowsTx(tx, orgId, [driverId]);
      return capturePtiOperationPhase(actor, { operation, phase: "beforeLoading", eventAt: new Date(), context: null }, tx);
    });
    expect(parsePtiOperationContext(captured)?.beforeLoading?.truckId).toBe(currentTruckId);
    expect((await owner.load.findUniqueOrThrow({ where: { id: loadId } })).truckId).toBe(truckId);
    await owner.driver.update({ where: { id: driverId }, data: { truckId } });
  });
});
