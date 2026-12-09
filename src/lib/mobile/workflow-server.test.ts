import { actor, loadId, vin, now, command, fakeTx } from "./workflow-server.fixture";
import { describe, expect, it } from "vitest";
import { DEFAULT_PTI_POLICY, type PtiPolicy } from "@/lib/pti-policy-contract";
import { parsePtiOperationContext, type PtiOperationContext } from "@/lib/pti-operation-context";
import {
  executeMobileWorkflowCommand,
  type MobileWorkflowCommandInput,
} from "./workflow-server";

const operationPolicy: PtiPolicy = { ...DEFAULT_PTI_POLICY, requirement: "required", beforeLoading: true, afterUnloading: true,
  effectiveDate: "2026-01-01", version: 7 };
const originalContext: PtiOperationContext = { version: 1, beforeLoading: {
  driverId: actor.driverId!, truckId: "original-truck", trailerId: "original-trailer",
  eventAt: "2026-07-26T12:00:00.000Z", policyVersion: 5, required: true, timeZone: "UTC",
} };

describe("Direct workflow PTI event capture", () => {
  it("persists arrival with the current driver, rig, policy and event timestamp", async () => {
    const store = fakeTx({ external: true, ptiPolicy: operationPolicy, rig: { truckId: "original-truck", trailerId: "original-trailer" } });
    expect(await executeMobileWorkflowCommand(actor, loadId,
      command("arrive-pickup", undefined, { workflowCapability: "driver-workflow-v2" }), {}, store.tx, now)).toMatchObject({ ok: true });
    expect(parsePtiOperationContext(store.operationContext())).toEqual({ version: 1, beforeLoading: {
      driverId: actor.driverId, truckId: "original-truck", trailerId: "original-trailer", eventAt: now.toISOString(),
      policyVersion: 7, required: true, timeZone: "UTC",
    } });
    expect(store.queries.loadWorkflow.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: "PickupArrived", ptiOperationContext: store.operationContext() }) }));
  });
  it("records delivery while retaining the original loading rig after dispatch changes equipment", async () => {
    const store = fakeTx({ state: "DeliveryInspected", loadStatus: "InTransit", ptiPolicy: operationPolicy,
      rig: { truckId: "replacement-truck", trailerId: null }, ptiOperationContext: originalContext });
    expect(await executeMobileWorkflowCommand(actor, loadId, command("complete"), {}, store.tx, now)).toMatchObject({ ok: true });
    expect(store.loadStatus()).toBe("Delivered");
    expect(parsePtiOperationContext(store.operationContext())).toEqual({ ...originalContext, afterUnloading: {
      ...originalContext.beforeLoading, eventAt: now.toISOString(), policyVersion: 7,
    } });
  });
  it("does not create retroactive unloading debt for legacy in-progress work", async () => {
    const store = fakeTx({ state: "DeliveryInspected", loadStatus: "InTransit", ptiPolicy: operationPolicy,
      rig: { truckId: "current-truck", trailerId: null } });
    expect(await executeMobileWorkflowCommand(actor, loadId, command("complete"), {}, store.tx, now)).toMatchObject({ ok: true });
    expect(parsePtiOperationContext(store.operationContext())).toEqual({ version: 1 });
  });
  it("still blocks the next operation for an original rig's historical unloading task after policy becomes optional", async () => {
    const store = fakeTx({ state: "PickupArrived", external: true, rig: { truckId: "replacement-truck", trailerId: null },
      historicalOperations: [{ id: "old-workflow", loadId: "delivered-old-load", inTransitAt: now,
        load: { orderId: "old-order", driverId: actor.driverId!, truckId: "replacement-truck", trailerId: null },
        ptiOperationContext: { ...originalContext, afterUnloading: { ...originalContext.beforeLoading!, eventAt: now.toISOString() } },
      }] });
    expect(await executeMobileWorkflowCommand(actor, loadId,
      command("start-transit", undefined, { workflowCapability: "driver-workflow-v2" }), {}, store.tx, now)).toMatchObject({
      ok: false, reason: "pti_required", pti: { reason: "pti_equipment_required", phase: "afterUnloading", operation: { kind: "load", id: "delivered-old-load" } },
    });
    expect(store.queries.ptiInspection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ truckId: "original-truck", trailerId: "original-trailer" }) }));
    expect(store.loadStatus()).toBe("Pending");
    expect(store.ledger.size).toBe(0);
  });
});

describe("executeMobileWorkflowCommand", () => {
  it("refuses Direct workflow creation when a released Trip owns the load", async () => {
    const store = fakeTx({
      state: null,
      tripOwner: { id: "trip-1", tripNumber: "TRIP-000001" },
    });
    await expect(executeMobileWorkflowCommand(
      actor,
      loadId,
      command("acknowledge"),
      {},
      store.tx,
      now
    )).resolves.toEqual({
      ok: false,
      reason: "trip_owned",
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
    });
    expect(store.ledger.size).toBe(0);
  });

  it("executes the complete ordered path and preserves integer-cent earnings", async () => {
    const store = fakeTx();
    const inputs: MobileWorkflowCommandInput[] = [
      command("acknowledge"),
      command("arrive-pickup", undefined, {
        location: { lat: 40.1, lng: -74.1, accuracy: 8 },
      }),
      command("validate-vin", undefined, { vin, vehicleId: "vehicle-1" }),
      command("confirm-pickup-inspection"),
      command("start-transit"),
      command("arrive-delivery"),
      command("confirm-delivery-inspection"),
      command("complete"),
    ];
    let result;
    for (const input of inputs) {
      result = await executeMobileWorkflowCommand(
        actor,
        loadId,
        input,
        {},
        store.tx,
        now
      );
      expect(result.ok).toBe(true);
    }
    expect(store.state()).toBe("Completed");
    expect(store.loadStatus()).toBe("Delivered");
    expect(store.ledger.size).toBe(8);
    expect(result).toMatchObject({
      ok: true,
      earningsCents: 65_000,
      workflow: { state: "Completed", completedSteps: 8 },
    });
  });

  it("rejects a skipped transition without writing a command", async () => {
    const store = fakeTx();
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("arrive-pickup"),
        {},
        store.tx,
        now
      )
    ).toEqual({
      ok: false,
      reason: "invalid_state",
      actual: "Assigned",
      expected: "Acknowledged",
    });
    expect(store.ledger.size).toBe(0);
  });

  it("replays the original result exactly once and rejects request-id reuse", async () => {
    const store = fakeTx();
    const first = command("acknowledge", "stable-request");
    expect(
      await executeMobileWorkflowCommand(actor, loadId, first, {}, store.tx, now)
    ).toMatchObject({ ok: true, replayed: false });
    expect(
      await executeMobileWorkflowCommand(actor, loadId, first, {}, store.tx, now)
    ).toMatchObject({
      ok: true,
      replayed: true,
      workflow: { state: "Acknowledged" },
    });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("arrive-pickup", "stable-request"),
        {},
        store.tx,
        now
      )
    ).toEqual({ ok: false, reason: "idempotency_collision" });
    expect(store.ledger.size).toBe(1);
  });

  it("fails closed outside the assigned driver's load scope", async () => {
    const store = fakeTx({ lockFound: false });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("acknowledge"),
        {},
        store.tx,
        now
      )
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects a mismatched VIN", async () => {
    const store = fakeTx({ state: "PickupArrived" });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("validate-vin", undefined, {
          vin: "1FTFW1E50PFA00002",
          vehicleId: "vehicle-1",
        }),
        {},
        store.tx,
        now
      )
    ).toEqual({ ok: false, reason: "vin_mismatch" });
  });

  it("rejects signed pickup evidence with a missing required angle", async () => {
    const store = fakeTx({ state: "VinVerified", missingAngle: "odometer" });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("confirm-pickup-inspection"),
        {},
        store.tx,
        now
      )
    ).toEqual({
      ok: false,
      reason: "insufficient_evidence",
      phase: "Pickup",
      missingAngles: ["odometer"],
    });
  });

  it("rejects delivery evidence when pickup was skipped", async () => {
    const store = fakeTx({
      state: "DeliveryArrived",
      loadStatus: "InTransit",
      pickupSigned: false,
    });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("confirm-delivery-inspection"),
        {},
        store.tx,
        now
      )
    ).toEqual({
      ok: false,
      reason: "inspection_unsigned",
      phase: "Pickup",
    });
  });

  it("rejects a coarse load-status race even when the workflow state looks valid", async () => {
    const store = fakeTx({ state: "PickupInspected", loadStatus: "InTransit" });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("start-transit"),
        {},
        store.tx,
        now
      )
    ).toEqual({ ok: false, reason: "load_status_conflict" });
    expect(store.state()).toBe("PickupInspected");
  });

  it("refuses to complete a COD load with no reported outcome", async () => {
    const store = fakeTx({
      state: "DeliveryInspected",
      loadStatus: "InTransit",
      paymentMethod: "COD",
      codReported: false,
    });
    expect(
      await executeMobileWorkflowCommand(
        actor,
        loadId,
        command("complete"),
        {},
        store.tx,
        now
      )
    ).toEqual({ ok: false, reason: "cod_unresolved" });
    // The load must NOT be Delivered — a refusal that still moves the status
    // is the defect, not the guard.
    expect(store.loadStatus()).toBe("InTransit");
    expect(store.state()).toBe("DeliveryInspected");
  });

  it("completes a COD load once the driver has filed any outcome", async () => {
    // Including "not collected": the report is the audited override, so a
    // driver who could not collect records why instead of being stuck.
    const store = fakeTx({
      state: "DeliveryInspected",
      loadStatus: "InTransit",
      paymentMethod: "COD",
      codReported: true,
    });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("complete"),
      {},
      store.tx,
      now
    );
    expect(result.ok).toBe(true);
    expect(store.loadStatus()).toBe("Delivered");
  });

  it("leaves a non-COD load alone", async () => {
    const store = fakeTx({
      state: "DeliveryInspected",
      loadStatus: "InTransit",
      paymentMethod: "BILL",
      codReported: false,
    });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("complete"),
      {},
      store.tx,
      now
    );
    expect(result.ok).toBe(true);
    expect(store.loadStatus()).toBe("Delivered");
  });
  // The dead end this closes, exercised through the real command path rather
  // than the gate in isolation. A one-vehicle fixture cannot see any of it.
  it("refuses pickup while a second assigned vehicle has no evidence", async () => {
    const store = fakeTx({ state: "VinVerified", secondVehicle: true });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("confirm-pickup-inspection"),
      {},
      store.tx,
      now
    );
    expect(result).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("advances pickup once the office waives the vehicle that is not there", async () => {
    const store = fakeTx({
      state: "VinVerified",
      secondVehicle: true,
      waivedVehicleIds: ["vehicle-2"],
    });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("confirm-pickup-inspection"),
      {},
      store.tx,
      now
    );
    expect(result.ok).toBe(true);
  });

  it("does not let a waiver for another load's vehicle release this gate", async () => {
    const store = fakeTx({
      state: "VinVerified",
      secondVehicle: true,
      waivedVehicleIds: ["vehicle-from-another-load"],
    });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("confirm-pickup-inspection"),
      {},
      store.tx,
      now
    );
    expect(result).toEqual({ ok: false, reason: "inspection_missing" });
  });

  it("re-checks custody when the freight actually leaves the yard", async () => {
    // The pickup gate ran back at confirm-pickup-inspection. A car added to the
    // order in between would otherwise leave with no evidence at all.
    const store = fakeTx({
      state: "PickupInspected",
      loadStatus: "Pending",
      secondVehicle: true,
    });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("start-transit"),
      {},
      store.tx,
      now
    );
    expect(result).toEqual({ ok: false, reason: "inspection_missing" });
    expect(store.loadStatus()).toBe("Pending");
  });

  it("starts transit when every vehicle is accounted for", async () => {
    const store = fakeTx({ state: "PickupInspected", loadStatus: "Pending" });
    const result = await executeMobileWorkflowCommand(
      actor,
      loadId,
      command("start-transit"),
      {},
      store.tx,
      now
    );
    expect(result.ok).toBe(true);
    expect(store.loadStatus()).toBe("InTransit");
  });
});

describe('driver-workflow-v2 movement boundaries', () => {
  it('records four external movement steps without native inspection or VIN evidence', async () => {
    const store = fakeTx({ external: true });
    for (const name of ['arrive-pickup', 'start-transit', 'arrive-delivery', 'complete'] as const) {
      const result = await executeMobileWorkflowCommand(actor, loadId,
        command(name, undefined, { workflowCapability: 'driver-workflow-v2' }), {}, store.tx, now);
      expect(result).toMatchObject({ ok: true, inspectionId: null });
    }
    expect(store.state()).toBe('Completed');
    expect(store.loadStatus()).toBe('Delivered');
    expect(store.ledger.size).toBe(4);
    expect([...store.ledger.values()].every(row => row.inspectionId === null)).toBe(true);
  });

  it.each(['BILL', 'COP'])('requires an updated client for external %s loads', async paymentMethod => {
    const store = fakeTx({ external: true, paymentMethod });
    expect(await executeMobileWorkflowCommand(actor, loadId, command('arrive-pickup'), {}, store.tx, now))
      .toEqual({ ok: false, reason: 'update_required' });
    expect(store.ledger.size).toBe(0);
  });

  it('cannot record movement after dispatch waived every assigned vehicle', async () => {
    const store = fakeTx({ external: true, state: 'PickupArrived', waivedVehicleIds: ['vehicle-1'] });
    expect(await executeMobileWorkflowCommand(actor, loadId,
      command('start-transit', undefined, { workflowCapability: 'driver-workflow-v2' }), {}, store.tx, now))
      .toEqual({ ok: false, reason: 'all_vehicles_waived' });
    expect(store.loadStatus()).toBe('Pending');
    expect(store.ledger.size).toBe(0);
  });

  it('requires COP at pickup and allows COD to wait until delivery', async () => {
    for (const paymentMethod of ['COP', 'COD']) {
      const store = fakeTx({ external: true, state: 'PickupArrived', paymentMethod });
      const result = await executeMobileWorkflowCommand(actor, loadId,
        command('start-transit', undefined, { workflowCapability: 'driver-workflow-v2' }), {}, store.tx, now);
      expect(result).toMatchObject(paymentMethod === 'COP'
        ? { ok: false, reason: 'cod_unresolved' } : { ok: true });
    }
  });

  it('a recorded COP outcome clears pickup and stays cleared at delivery', async () => {
    const store = fakeTx({ external: true, state: 'PickupArrived', paymentMethod: 'COP', codReported: true });
    for (const name of ['start-transit', 'arrive-delivery', 'complete'] as const) {
      expect(await executeMobileWorkflowCommand(actor, loadId,
        command(name, undefined, { workflowCapability: 'driver-workflow-v2' }), {}, store.tx, now))
        .toMatchObject({ ok: true });
    }
    expect(store.loadStatus()).toBe('Delivered');
  });
});
