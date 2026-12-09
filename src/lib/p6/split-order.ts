import "server-only";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { loadEquipmentSnapshot } from "@/lib/driver-equipment";
import { isLoadSettled } from "@/lib/load-settlement-guard";
import { confirmAllocationCents } from "@/lib/money";
import { lockDriversThenOrderLoadTx } from "@/lib/p6/load-update-guard";
import type { OrgSession } from "@/lib/require-auth";
import { assertTripCompensationGrossEditableTx } from "@/lib/trips/compensation-guard";

export type SplitOrderRejection =
  | "NOT_FOUND"
  | "STALE"
  | "INVALID_VEHICLES"
  | "ALL_VEHICLES"
  | "DRIVER_NOT_FOUND"
  | "PROTECTED_EVIDENCE"
  | "ORDER_NOT_DRAFT_FINANCIAL"
  | "COMPATIBILITY_WRITER_ACTIVE"
  | "ALREADY_SPLIT";

export type SplitOrderResult =
  | { ok: true; sourceLoadId: string; newLoadId: string; splitSequence: number }
  | { ok: false; reason: SplitOrderRejection };

/**
 * Confirms one reviewed split atomically: selected Vehicles move to a new Load,
 * both exact-cent compensations become Confirmed, and Order conservation is
 * checked here and again by the deferred database constraint trigger.
 */
export async function splitOrderTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  input: {
    orderId: string;
    sourceLoadId: string;
    selectedVehicleIds: readonly string[];
    newDriverId: string;
    expectedOrderUpdatedAt: Date;
    sourceAllocation: { allocatedGrossCents: number; driverPayCents: number };
    newAllocation: { allocatedGrossCents: number; driverPayCents: number };
    route: string;
    ip?: string;
    userAgent?: string;
  }
): Promise<SplitOrderResult> {
  // Discovery is deliberately non-locking. Every assignment-capable writer
  // shares Driver(s) -> Order -> Load; after that prefix we re-read the source
  // authoritatively and abort if its assignment/order changed in the gap.
  const discoveredSource = await tx.load.findFirst({
    where: {
      id: input.sourceLoadId,
      orgId: actor.orgId,
      orderId: input.orderId,
    },
    select: { orderId: true, driverId: true },
  });
  if (!discoveredSource) return { ok: false, reason: "NOT_FOUND" };
  const bridge = await tx.$queryRaw<Array<{ capable: boolean }>>`
    SELECT
      obj_description(to_regprocedure('public.p6_split_capability()'), 'pg_proc')
        = 'bridge-aware-v1'
      AND (
        SELECT COUNT(DISTINCT tgname) = 5
        FROM pg_trigger
        WHERE tgname IN (
          'p6_mirror_legacy_load_insert_before',
          'p6_mirror_legacy_load_update_before',
          'p6_mirror_legacy_vehicles_insert_after',
          'p6_mirror_legacy_vehicles_update_after',
          'p6_mirror_legacy_financials_after'
        ) AND NOT tgisinternal
      ) AS capable
  `;
  if (!bridge[0]?.capable) {
    return { ok: false, reason: "COMPATIBILITY_WRITER_ACTIVE" };
  }
  await lockDriversThenOrderLoadTx(
    tx,
    actor.orgId,
    [discoveredSource.driverId, input.newDriverId],
    input.sourceLoadId,
    discoveredSource.orderId
  );
  await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;

  const order = await tx.order.findFirst({
    where: { id: input.orderId, orgId: actor.orgId, voidedAt: null },
    include: { financials: true },
  });
  const source = await tx.load.findFirst({
    where: { id: input.sourceLoadId, orgId: actor.orgId },
  });
  if (!order || !source || !order.financials) return { ok: false, reason: "NOT_FOUND" };
  if (
    source.driverId !== discoveredSource.driverId ||
    source.orderId !== discoveredSource.orderId
  ) {
    return { ok: false, reason: "STALE" };
  }
  if (order.updatedAt.getTime() !== input.expectedOrderUpdatedAt.getTime()) {
    return { ok: false, reason: "STALE" };
  }
  if (
    order.financials.invoiceStatus !== "Pending" ||
    order.financials.invoiceNumber != null ||
    order.financials.qboDocId != null
  ) {
    return { ok: false, reason: "ORDER_NOT_DRAFT_FINANCIAL" };
  }
  if (source.collectionAmountCents != null || source.collectionPayer || source.collectionInstrument || await tx.codCollection.count({ where: { orgId: actor.orgId, loadId: source.id } })) return { ok: false, reason: "PROTECTED_EVIDENCE" };
  if (source.status !== "Pending") return { ok: false, reason: "PROTECTED_EVIDENCE" };

  const [vehicles, inspectionCount, settlementLineCount, settledTripMembershipCount, checkinCount, driver, maxSplit, orderLoadCount] =
    await Promise.all([
      tx.vehicle.findMany({
        where: {
          orgId: actor.orgId,
          orderId: input.orderId,
          assignedLoadId: input.sourceLoadId,
          voidedAt: null,
        },
        orderBy: { position: "asc" },
      }),
      tx.loadInspection.count({
        where: {
          orgId: actor.orgId,
          loadId: input.sourceLoadId,
        },
      }),
      tx.settlementLine.count({
        where: { orgId: actor.orgId, loadId: input.sourceLoadId, kind: "load" },
      }),
      tx.tripLoad.count({
        where: {
          orgId: actor.orgId,
          loadId: input.sourceLoadId,
          removedAt: null,
          // prisma-not-ok: settledOnSettlementId is nullable; non-null is the settled signal.
          trip: { settledOnSettlementId: { not: null } },
        },
      }),
      tx.loadCheckin.count({ where: { orgId: actor.orgId, loadId: input.sourceLoadId } }),
      tx.driver.findFirst({
        where: { id: input.newDriverId, orgId: actor.orgId, status: "Active" },
        select: { id: true, name: true, truckId: true, trailerId: true },
      }),
      tx.load.aggregate({
        where: { orgId: actor.orgId, orderId: input.orderId },
        _max: { splitSequence: true },
      }),
      tx.load.count({ where: { orgId: actor.orgId, orderId: input.orderId } }),
    ]);
  if (
    isLoadSettled({
      settledOnSettlementId: source.settledOnSettlementId,
      hasLoadSettlementLine: settlementLineCount > 0,
      hasSettledTripMembership: settledTripMembershipCount > 0,
    }) ||
    inspectionCount > 0 ||
    checkinCount > 0
  ) {
    return { ok: false, reason: "PROTECTED_EVIDENCE" };
  }
  if (!driver) return { ok: false, reason: "DRIVER_NOT_FOUND" };
  if (orderLoadCount !== 1) return { ok: false, reason: "ALREADY_SPLIT" };
  const selected = new Set(input.selectedVehicleIds);
  if (vehicles.length === 0 || vehicles.some((vehicle) => !vehicle.id)) {
    return { ok: false, reason: "INVALID_VEHICLES" };
  }
  const selectedVehicles = vehicles.filter((vehicle) => selected.has(vehicle.id));
  if (selectedVehicles.length !== selected.size) return { ok: false, reason: "INVALID_VEHICLES" };
  if (selectedVehicles.length === vehicles.length) return { ok: false, reason: "ALL_VEHICLES" };

  const [sourceSettlement, newSettlement] = confirmAllocationCents(
    order.financials.grossRate,
    [input.sourceAllocation, input.newAllocation]
  );
  await assertTripCompensationGrossEditableTx(
    tx,
    actor.orgId,
    source.id,
    sourceSettlement.grossRate
  );
  const remaining = vehicles.filter((vehicle) => !selected.has(vehicle.id));
  const splitSequence = (maxSplit._max.splitSequence ?? 0) + 1;

  await tx.order.update({
    where: { id: order.id },
    data: { allocationStatus: "Draft" },
  });
  await tx.loadCompensation.updateMany({
    where: { orgId: actor.orgId, orderId: order.id },
    data: { allocationStatus: "Draft" },
  });

  const primaryNew = selectedVehicles[0];
  const newLoad = await tx.load.create({
    data: {
      orgId: actor.orgId,
      orderId: order.id,
      splitSequence,
      status: "Pending",
      driverId: driver.id,
      driverAssigned: driver.name,
      ...loadEquipmentSnapshot(driver),
      origin: source.origin,
      destination: source.destination,
      customerName: source.customerName,
      customerId: source.customerId,
      dates: source.dates,
      additionalNotes: source.additionalNotes,
      carrierContact: source.carrierContact,
      carrierMC: source.carrierMC,
      carrierName: source.carrierName,
      promisedDeliveryDate: source.promisedDeliveryDate,
      distanceMiles: source.distanceMiles,
      // A split load is by construction the SAME lane as its source — its
      // coordinates are known for free, no Nominatim call needed (review F5).
      originLat: source.originLat,
      originLng: source.originLng,
      destLat: source.destLat,
      destLng: source.destLng,
      destinationAddress: source.destinationAddress,
      destinationContact: source.destinationContact,
      destinationType: source.destinationType,
      originAddress: source.originAddress,
      originContact: source.originContact,
      originType: source.originType,
      paymentTerms: source.paymentTerms,
      pickupDate: source.pickupDate,
      deliveryDate: source.deliveryDate,
      shipperAddress: source.shipperAddress,
      shipperContact: source.shipperContact,
      specialInstructions: source.specialInstructions,
      paymentMethod: source.paymentMethod,
      vehicleCount: selectedVehicles.length,
      vehicleInfo: primaryNew.vehicleInfo,
      vin: primaryNew.rawVin,
      vehicleType: primaryNew.vehicleType,
      vehicleColor: primaryNew.vehicleColor,
      vehicleWeight: primaryNew.vehicleWeight,
      vehicleDimensions: primaryNew.vehicleDimensions,
      vehicleLotNumber: primaryNew.vehicleLotNumber,
      needsReview: selectedVehicles.some((vehicle) => vehicle.needsReview),
    },
  });

  await tx.vehicle.updateMany({
    where: {
      orgId: actor.orgId,
      orderId: order.id,
      id: { in: selectedVehicles.map((vehicle) => vehicle.id) },
      assignedLoadId: source.id,
      voidedAt: null,
    },
    data: { assignedLoadId: newLoad.id },
  });
  await tx.load.update({
    where: { id: source.id },
    data: {
      vehicleCount: remaining.length,
      vehicleInfo: remaining[0].vehicleInfo,
      vin: remaining[0].rawVin,
      vehicleType: remaining[0].vehicleType,
      vehicleColor: remaining[0].vehicleColor,
      vehicleWeight: remaining[0].vehicleWeight,
      vehicleDimensions: remaining[0].vehicleDimensions,
      vehicleLotNumber: remaining[0].vehicleLotNumber,
      needsReview: remaining.some((vehicle) => vehicle.needsReview),
    },
  });

  await tx.loadCompensation.upsert({
    where: { loadId: source.id },
    create: {
      orgId: actor.orgId,
      orderId: order.id,
      loadId: source.id,
      allocatedGrossCents: sourceSettlement.grossRate,
      driverPayCents: sourceSettlement.driverPay,
      netProfitCents: sourceSettlement.netProfit,
      allocationStatus: "Confirmed",
    },
    update: {
      allocatedGrossCents: sourceSettlement.grossRate,
      driverPayCents: sourceSettlement.driverPay,
      netProfitCents: sourceSettlement.netProfit,
      allocationStatus: "Confirmed",
    },
  });
  await tx.loadCompensation.create({
    data: {
      orgId: actor.orgId,
      orderId: order.id,
      loadId: newLoad.id,
      allocatedGrossCents: newSettlement.grossRate,
      driverPayCents: newSettlement.driverPay,
      netProfitCents: newSettlement.netProfit,
      allocationStatus: "Confirmed",
    },
  });
  await tx.order.update({
    where: { id: order.id },
    data: { allocationStatus: "Confirmed" },
  });

  await logActionCritical(actor, {
    action: "order.split.confirm",
    entityType: "Order",
    entityId: order.id,
    changes: {
      before: { loadId: source.id, vehicleIds: vehicles.map((vehicle) => vehicle.id) },
      after: {
        sourceLoadId: source.id,
        newLoadId: newLoad.id,
        movedVehicleIds: selectedVehicles.map((vehicle) => vehicle.id),
        allocations: [sourceSettlement, newSettlement],
      },
    },
    route: input.route,
    ip: input.ip,
    userAgent: input.userAgent,
  }, tx);
  return { ok: true, sourceLoadId: source.id, newLoadId: newLoad.id, splitSequence };
}
