import "server-only";
import { assertCollectionInstructionsEditableTx, CollectionInstructionError } from "./collection-instructions";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { loadEquipmentSnapshot } from "@/lib/driver-equipment";
import { decideSettledLoadEdit } from "@/lib/load-settlement-guard";
import { readSettledLoadStateTx } from "@/lib/load-settlement-status-server";
import {
  guardLoadWorkflowReassignment,
  reconcileAssignedWorkflow,
  scheduleNewLoadAssignmentNotification,
} from "@/lib/mobile/load-assignment-server";
import { settle, settleManual } from "@/lib/money";
import {
  lockDriversThenOrderLoadTx,
  sharedOrderMutationBlocked,
} from "@/lib/p6/load-update-guard";
import { syncLegacyLoadAggregateTx } from "@/lib/p6/legacy-sync";
import type { OrgSession } from "@/lib/require-auth";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import { withOrg } from "@/lib/with-org";

type Tx = Prisma.TransactionClient;

export type LoadDriverAssignmentCode =
  | "LOAD_NOT_FOUND"
  | "LOAD_AMBIGUOUS"
  | "DRIVER_NOT_FOUND"
  | "DRIVER_AMBIGUOUS"
  | "DRIVER_INACTIVE"
  | "ASSIGNMENT_CHANGED"
  | "WORKFLOW_STARTED"
  | "COLLECTION_LOCKED"
  | "LOAD_TRIP_OWNED"
  | "SETTLED_LOAD"
  | "SHARED_ORDER"
  | "ALREADY_ASSIGNED";

export type LoadDriverAssignmentResult =
  | { ok: false; code: LoadDriverAssignmentCode; message: string }
  | {
      ok: true;
      changed: true;
      message: string;
      previousDriverId: string | null;
      load: {
        id: string;
        driverId: string | null;
        loadNumber: string | null;
        vehicleInfo: string | null;
        origin: string;
        destination: string;
        pickupDate: Date | null;
      };
    };

function refused(code: LoadDriverAssignmentCode, message: string): LoadDriverAssignmentResult {
  return { ok: false, code, message };
}

/**
 * Governed non-web driver assignment. This owns the same invariants as the
 * load route while supporting transports (Telegram today) that cannot submit
 * the full PUT contract. Every mutable fact is re-read under the transaction.
 */
export async function assignLoadDriverTx(input: {
  tx: Tx;
  actor: OrgSession;
  loadRef: string;
  driverName: string;
  route: string;
}): Promise<LoadDriverAssignmentResult> {
  const { tx, actor } = input;
  const loads = await tx.load.findMany({
    where: {
      orgId: actor.orgId,
      OR: [{ id: input.loadRef }, { loadNumber: input.loadRef }],
    },
    select: { id: true, loadNumber: true, orderId: true, driverId: true },
  });
  if (loads.length === 0) {
    return refused("LOAD_NOT_FOUND", `❌ No load found matching '${input.loadRef}'.`);
  }
  if (loads.length > 1) {
    return refused(
      "LOAD_AMBIGUOUS",
      `⚠️ ${loads.length} loads match '${input.loadRef}'. Use the exact load id.`
    );
  }

  const matchingDrivers = await tx.driver.findMany({
    where: {
      orgId: actor.orgId,
      name: { contains: input.driverName, mode: "insensitive" },
    },
    select: { id: true, name: true, status: true },
  });
  if (matchingDrivers.length === 0) {
    return refused("DRIVER_NOT_FOUND", `❌ No driver found matching '${input.driverName}'.`);
  }
  const activeDrivers = matchingDrivers.filter(({ status }) => status !== "Inactive");
  if (activeDrivers.length === 0) {
    return refused(
      "DRIVER_INACTIVE",
      `❌ Driver '${input.driverName}' is inactive and cannot receive a load.`
    );
  }
  if (activeDrivers.length > 1) {
    return refused(
      "DRIVER_AMBIGUOUS",
      `⚠️ ${activeDrivers.length} active drivers match '${input.driverName}': ${activeDrivers
        .map(({ name }) => name)
        .join(", ")}. Be more specific.`
    );
  }

  const candidate = loads[0];
  const selectedDriverId = activeDrivers[0].id;
  await takeLoadOwnerLock(tx, actor.orgId, candidate.id);
  const tripOwner = await readActiveTripOwner(tx, actor.orgId, candidate.id);
  if (tripOwner) {
    return refused(
      "LOAD_TRIP_OWNED",
      `❌ Load ${candidate.loadNumber ?? candidate.id} belongs to ${tripOwner.tripNumber} and cannot also be dispatched directly.`
    );
  }
  await lockDriversThenOrderLoadTx(
    tx,
    actor.orgId,
    [candidate.driverId, selectedDriverId],
    candidate.id,
    candidate.orderId
  );
  const current = await tx.load.findFirst({
    where: { id: candidate.id, orgId: actor.orgId },
    include: {
      financials: true,
      driverWorkflow: { select: { id: true, state: true } },
      order: { select: { _count: { select: { loads: true } } } },
    },
  });
  if (!current) {
    return refused("LOAD_NOT_FOUND", `❌ No load found matching '${input.loadRef}'.`);
  }
  if (
    current.driverId !== candidate.driverId ||
    current.orderId !== candidate.orderId
  ) {
    return refused(
      "ASSIGNMENT_CHANGED",
      "⚠️ This load changed in another session. Refresh and retry the assignment."
    );
  }
  if (current.driverId === selectedDriverId) {
    return refused(
      "ALREADY_ASSIGNED",
      `ℹ️ Load ${current.loadNumber ?? current.id} is already assigned to ${activeDrivers[0].name}.`
    );
  }

  const driver = await tx.driver.findFirst({
    where: { id: selectedDriverId, orgId: actor.orgId, status: "Active" },
  });
  if (!driver) {
    return refused(
      "DRIVER_INACTIVE",
      `❌ Driver '${input.driverName}' is inactive or no longer available.`
    );
  }

  try {
    await assertCollectionInstructionsEditableTx(tx, actor.orgId, current, { driverId: driver.id });
  } catch (error) {
    if (error instanceof CollectionInstructionError) return refused("COLLECTION_LOCKED", error.message);
    throw error;
  }

  const workflow = await guardLoadWorkflowReassignment({
    actor,
    currentDriverId: current.driverId,
    nextDriverId: driver.id,
    workflow: current.driverWorkflow,
    loadId: current.id,
    route: input.route,
    tx,
  });
  if (!workflow.allowed) return refused("WORKFLOW_STARTED", `❌ ${workflow.reason}`);

  const settledState = await readSettledLoadStateTx(
    tx,
    actor.orgId,
    current.id,
    current.settledOnSettlementId
  );
  const settled = decideSettledLoadEdit(
    settledState,
    { driverId: driver.id }
  );
  if (settled.blocked) return refused("SETTLED_LOAD", `❌ ${settled.message}`);

  if (sharedOrderMutationBlocked({
    loadCount: current.order?._count.loads ?? 0,
    driverIdChanges: true,
    financialsPresent: false,
    updateData: { driverId: driver.id },
  })) {
    return refused(
      "SHARED_ORDER",
      "❌ Shared-Order driver changes require the reviewed split-allocation workflow."
    );
  }

  const allocation = current.financials
    ? (driver.marginPercent > 0
        ? settle(current.financials.grossRate, driver.marginPercent)
        : settleManual(current.financials.grossRate, current.financials.driverPay))
    : null;
  const equipment = loadEquipmentSnapshot(driver);
  const updated = await tx.load.update({
    where: { id: current.id },
    data: {
      driverId: driver.id,
      driverAssigned: driver.name,
      ...equipment,
      financials: allocation ? { update: allocation } : undefined,
    },
    include: { financials: true },
  });
  await reconcileAssignedWorkflow({
    tx,
    orgId: actor.orgId,
    loadId: current.id,
    workflow: current.driverWorkflow,
    nextDriverId: driver.id,
    shouldReconcile: workflow.reconcileAssignedWorkflow,
  });
  await syncLegacyLoadAggregateTx(tx, actor.orgId, current.id);
  await logActionCritical(actor, {
    action: "load.assign.telegram",
    entityType: "Load",
    entityId: current.id,
    changes: {
      before: {
        driverId: current.driverId,
        driverAssigned: current.driverAssigned,
        truckId: current.truckId,
        trailerId: current.trailerId,
        driverPay: current.financials?.driverPay ?? null,
        netProfit: current.financials?.netProfit ?? null,
      },
      after: {
        driverId: updated.driverId,
        driverAssigned: updated.driverAssigned,
        truckId: updated.truckId,
        trailerId: updated.trailerId,
        driverPay: updated.financials?.driverPay ?? null,
        netProfit: updated.financials?.netProfit ?? null,
      },
    },
    route: input.route,
  }, tx);

  return {
    ok: true,
    changed: true,
    previousDriverId: current.driverId,
    message: `✅ Load ${updated.loadNumber ?? updated.id} assigned to ${driver.name}.`,
    load: updated,
  };
}

/** Transaction + post-commit notification boundary for external transports. */
export async function assignLoadDriver(input: {
  actor: OrgSession;
  loadRef: string;
  driverName: string;
  route: string;
}): Promise<LoadDriverAssignmentResult> {
  const result = await withOrg(input.actor.orgId, (tx) =>
    assignLoadDriverTx({ ...input, tx })
  );
  if (result.ok) {
    scheduleNewLoadAssignmentNotification({
      orgId: input.actor.orgId,
      previousDriverId: result.previousDriverId,
      load: result.load,
    });
  }
  return result;
}
