import { parseExternalInspectionPolicy } from "@/lib/external-inspection/contract";
import "server-only";
import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { logActionCritical } from "@/lib/audit-critical";
import { isLoadSettled } from "@/lib/load-settlement-guard";
import { countClaimsOnLoad } from "@/lib/claims/claim-evidence-guard";
import {
  normalizeVehicleCollection,
  duplicateVinPositions,
  type VehicleDetailInput,
} from "@/lib/p6/vehicle-contract";

export type VehicleWriteRejection =
  | "NOT_FOUND"
  | "STALE"
  | "PROTECTED_REMOVAL"
  | "REASON_REQUIRED"
  | "ORDER_VEHICLE_LIMIT"
  | "DUPLICATE_VIN"
  | "ROLLOUT_PAUSED";

export type VehicleWriteResult =
  | { ok: true; vehicles: Awaited<ReturnType<typeof activeVehicles>>; orderUpdatedAt: Date }
  | { ok: false; reason: VehicleWriteRejection };

function activeVehicles(
  tx: Prisma.TransactionClient,
  orgId: string,
  orderId: string,
  loadId: string
) {
  return tx.vehicle.findMany({
    where: { orgId, orderId, assignedLoadId: loadId, voidedAt: null },
    orderBy: { position: "asc" },
  });
}

function identityChanged(
  before: Awaited<ReturnType<typeof activeVehicles>>[number],
  after: ReturnType<typeof normalizeVehicleCollection>[number]
): boolean {
  return [
    "vehicleInfo",
    "rawVin",
    "normalizedVin",
    "vehicleType",
    "vehicleColor",
    "vehicleWeight",
    "vehicleDimensions",
    "vehicleLotNumber",
  ].some((key) => before[key as keyof typeof before] !== after[key as keyof typeof after]);
}

async function hasProtectedEvidence(
  tx: Prisma.TransactionClient,
  orgId: string,
  orderId: string,
  loadId: string,
  settledOnSettlementId: string | null
): Promise<boolean> {
  const [bindingInspections, settlementLines, settledTripMemberships, financials, claims] = await Promise.all([
    tx.loadInspection.count({
      // Voided evidence is still historical evidence and its restrictive FK
      // continues to bind the referenced Vehicle identity.
      where: { orgId, loadId },
    }),
    tx.settlementLine.count({
      where: {
        orgId,
        loadId,
        kind: "load",
        settlement: { status: { in: ["Draft", "Finalized", "Paid"] } },
      },
    }),
    tx.tripLoad.count({
      where: {
        orgId,
        loadId,
        removedAt: null,
        // prisma-not-ok: settledOnSettlementId is nullable; non-null is the settled signal.
        trip: { settledOnSettlementId: { not: null } },
      },
    }),
    tx.orderFinancials.findFirst({
      where: { orgId, orderId },
      select: { invoiceStatus: true, invoiceNumber: true, qboDocId: true },
    }),
    // ANY status — the Claim → Vehicle RESTRICT FK binds voided rows too (same
    // rule as loadInspection above, :60-61). SAF-4a, spec R1-F1. The ONE
    // guard read (claim-evidence-guard.ts), shared with the draft-load delete.
    countClaimsOnLoad(tx, orgId, loadId),
  ]);
  return (
    isLoadSettled({
      settledOnSettlementId,
      hasLoadSettlementLine: settlementLines > 0,
      hasSettledTripMembership: settledTripMemberships > 0,
    }) ||
    bindingInspections > 0 ||
    claims > 0 ||
    (financials != null && (
      financials.invoiceStatus !== "Pending" ||
      financials.invoiceNumber != null ||
      financials.qboDocId != null
    ))
  );
}

/**
 * Replaces one Load's active Vehicle collection under an Order lock. Draft
 * facts update in place. Once legal/money evidence exists, identity corrections
 * void and supersede the old row; protected rows are never deleted or relabeled.
 */
export async function replaceLoadVehiclesTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: {
    orderId: string;
    loadId: string;
    expectedOrderUpdatedAt: Date;
    vehicles: readonly VehicleDetailInput[];
    reason?: string | null;
    route: string;
    ip?: string;
    userAgent?: string;
  }
): Promise<VehicleWriteResult> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Order"
    WHERE id = ${input.orderId} AND "orgId" = ${actor.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "NOT_FOUND" };
  const capability = await tx.$queryRaw<Array<{ enabled: boolean }>>`
    SELECT obj_description(
      to_regprocedure('public.p6_vehicle_mutation_capability()'), 'pg_proc'
    ) = 'vehicle-mutation-v1' AS enabled
  `;
  if (!capability[0]?.enabled) return { ok: false, reason: "ROLLOUT_PAUSED" };
  await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
  const lockedLoad = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${input.loadId} AND "orgId" = ${actor.orgId}
      AND "orderId" = ${input.orderId}
    FOR UPDATE
  `;
  if (lockedLoad.length === 0) return { ok: false, reason: "NOT_FOUND" };

  const [order, load] = await Promise.all([
    tx.order.findFirst({
      where: { id: input.orderId, orgId: actor.orgId, voidedAt: null },
      select: { id: true, updatedAt: true, needsReview: true },
    }),
    tx.load.findFirst({
      where: { id: input.loadId, orgId: actor.orgId, orderId: input.orderId },
      select: { id: true, createdAt: true, settledOnSettlementId: true, needsReview: true, cargoInspectionPolicy: true, customer: { select: { cargoInspectionProviderId: true } } },
    }),
  ]);
  if (!order || !load) return { ok: false, reason: "NOT_FOUND" };
  if (order.updatedAt.getTime() !== input.expectedOrderUpdatedAt.getTime()) {
    return { ok: false, reason: "STALE" };
  }

  const desired = normalizeVehicleCollection({
    vehicles: input.vehicles,
    declaredVehicleCount: input.vehicles.length,
    source: "manual",
  });
  const before = await activeVehicles(tx, actor.orgId, input.orderId, input.loadId);
  const allOrderVehicles = await tx.vehicle.findMany({
    where: { orgId: actor.orgId, orderId: input.orderId, voidedAt: null },
    orderBy: { position: "asc" },
  });
  const beforeById = new Map(before.map((vehicle) => [vehicle.id, vehicle]));
  const siblingVehicles = allOrderVehicles.filter((vehicle) => vehicle.assignedLoadId !== input.loadId);
  if (duplicateVinPositions([...input.vehicles, ...siblingVehicles]).length > 0) {
    return { ok: false, reason: "DUPLICATE_VIN" };
  }
  const usedIds = new Set<string>();
  const mapped = desired.map((vehicle, index) => {
    const requestedId = input.vehicles[index]?.id;
    const current = requestedId
      ? beforeById.get(requestedId)
      : before.find((candidate) => !usedIds.has(candidate.id));
    if (requestedId && (!current || usedIds.has(requestedId))) return null;
    if (current) usedIds.add(current.id);
    return { vehicle, current };
  });
  if (mapped.some((entry) => entry == null)) return { ok: false, reason: "STALE" };
  const removals = before.filter((vehicle) => !usedIds.has(vehicle.id));
  const additions = mapped.filter((entry) => entry?.current == null).length;
  if (allOrderVehicles.length - removals.length + additions > 12) {
    return { ok: false, reason: "ORDER_VEHICLE_LIMIT" };
  }
  const protectedEvidence = Boolean(parseExternalInspectionPolicy(load.cargoInspectionPolicy) || load.customer?.cargoInspectionProviderId) || await hasProtectedEvidence(
    tx,
    actor.orgId,
    input.orderId,
    input.loadId,
    load.settledOnSettlementId
  );
  if (protectedEvidence && removals.length > 0) {
    return { ok: false, reason: "PROTECTED_REMOVAL" };
  }
  const changedProtectedRows = protectedEvidence && (
    additions > 0 || mapped.some(
      (entry) => entry?.current && identityChanged(entry.current, entry.vehicle)
    )
  );
  const reason = input.reason?.trim() || null;
  if (changedProtectedRows && !reason) return { ok: false, reason: "REASON_REQUIRED" };

  // Remove trailing draft rows before shrinking the legacy mirror; its temporary
  // trigger correctly refuses to truncate a non-placeholder child.
  if (removals.length > 0) {
    await tx.vehicle.deleteMany({
      where: {
        orgId: actor.orgId,
        orderId: input.orderId,
        id: { in: removals.map((vehicle) => vehicle.id) },
      },
    });
  }

  // Update the compatibility mirror first. The live bridge may rewrite position
  // one as legacy-flat; the canonical writes below deliberately run afterward.
  await tx.load.update({
    where: { id: input.loadId },
    data: {
      vehicleCount: desired.length,
      vehicleInfo: desired[0].vehicleInfo,
      vin: desired[0].rawVin,
      vehicleType: desired[0].vehicleType,
      vehicleColor: desired[0].vehicleColor,
      vehicleWeight: desired[0].vehicleWeight,
      vehicleDimensions: desired[0].vehicleDimensions,
      vehicleLotNumber: desired[0].vehicleLotNumber,
      needsReview: load.needsReview || desired.some((vehicle) => vehicle.needsReview),
    },
  });

  const occupied = new Set(
    allOrderVehicles.filter((vehicle) => !removals.some((removed) => removed.id === vehicle.id))
      .map((vehicle) => vehicle.position)
  );
  const freePositions = Array.from({ length: 12 }, (_, index) => index + 1)
    .filter((position) => !occupied.has(position));
  for (const entry of mapped) {
    if (!entry) continue;
    const { vehicle: desiredVehicle, current } = entry;
    const position = current?.position ?? freePositions.shift();
    if (position == null) return { ok: false, reason: "ORDER_VEHICLE_LIMIT" };
    if (current && protectedEvidence && identityChanged(current, desiredVehicle)) {
      const replacementId = `p6v_${input.loadId}_${desiredVehicle.position}_${Date.now()}`;
      await tx.vehicle.update({
        where: { id: current.id },
        data: { voidedAt: new Date(), voidReason: reason },
      });
      await tx.vehicle.create({
        data: {
          id: replacementId,
          orgId: actor.orgId,
          orderId: input.orderId,
          assignedLoadId: input.loadId,
          ...desiredVehicle,
          position,
        },
      });
      await tx.vehicle.update({
        where: { id: current.id },
        data: { supersededByVehicleId: replacementId },
      });
    } else if (current) {
      await tx.vehicle.update({
        where: { id: current.id },
        data: { assignedLoadId: input.loadId, ...desiredVehicle, position },
      });
    } else {
      await tx.vehicle.create({
        data: {
          orgId: actor.orgId,
          orderId: input.orderId,
          assignedLoadId: input.loadId,
          ...desiredVehicle,
          position,
          createdAt: load.createdAt,
        },
      });
    }
  }

  // Removing a Vehicle can leave a global Order-position gap. Moving rows in
  // ascending order only shifts them downward into a free slot, so the partial
  // unique index is never transiently violated.
  const activeOrderVehicles = await tx.vehicle.findMany({
    where: { orgId: actor.orgId, orderId: input.orderId, voidedAt: null },
    orderBy: { position: "asc" },
    select: { id: true, position: true },
  });
  for (const [index, vehicle] of activeOrderVehicles.entries()) {
    const position = index + 1;
    if (vehicle.position !== position) {
      await tx.vehicle.update({ where: { id: vehicle.id }, data: { position } });
    }
  }

  const vehicles = await activeVehicles(tx, actor.orgId, input.orderId, input.loadId);
  const orderVehicleReviewCount = await tx.vehicle.count({
    where: { orgId: actor.orgId, orderId: input.orderId, voidedAt: null, needsReview: true },
  });
  const updatedOrder = await tx.order.update({
    where: { id: input.orderId },
    data: { needsReview: order.needsReview || orderVehicleReviewCount > 0 },
    select: { updatedAt: true },
  });
  await logActionCritical(actor, {
    action: "order.vehicles.replace",
    entityType: "Order",
    entityId: input.orderId,
    changes: {
      before: { vehicles: before },
      after: { vehicles, correctionReason: reason },
    },
    route: input.route,
    ip: input.ip,
    userAgent: input.userAgent,
  }, tx);
  return { ok: true, vehicles, orderUpdatedAt: updatedOrder.updatedAt };
}
