import "server-only";
import type { Prisma } from "@prisma/client";
import type { DeleteLoadBlockers } from "@/lib/loads/delete-load-blockers";
import { legacyVehicleRows } from "@/lib/p6/legacy-vehicle";
import type { NormalizedVehicleInput } from "@/lib/p6/vehicle-contract";
import { assertTripCompensationGrossEditableTx } from "@/lib/trips/compensation-guard";
import { countClaimsCitingVehicles, countClaimsOnLoad } from "@/lib/claims/claim-evidence-guard";

export function legacyOrderId(loadId: string): string {
  return `p6o_${loadId}`;
}

function legacyVehicleId(loadId: string, position: number): string {
  return `p6v_${loadId}_${position}`;
}

function hasVehicleIdentity(vehicle: {
  vehicleInfo: string | null;
  rawVin: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeight: string | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
}): boolean {
  return Object.values(vehicle).some((value) => value != null && value.trim().length > 0);
}

/**
 * Converges one legacy flat Load into its one-Order P6 compatibility projection.
 * The caller MUST pass its existing withOrg transaction; opening a second
 * transaction here would lose both atomicity and the RLS GUC.
 */
export async function syncLegacyLoadAggregateTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  options: { vehicles?: readonly NormalizedVehicleInput[] } = {}
): Promise<{ orderId: string; vehicleCount: number; hasFinancials: boolean }> {
  const observed = await tx.load.findFirst({
    where: { id: loadId, orgId },
    select: { orderId: true },
  });
  if (!observed) throw new Error("P6 sync refused: Load not found in tenant");
  const observedOrderId = observed.orderId ?? legacyOrderId(loadId);
  await tx.$queryRaw`
    SELECT id FROM "Order"
    WHERE id = ${observedOrderId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "Load"
    WHERE id = ${loadId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) throw new Error("P6 sync refused: Load not found in tenant");

  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    include: { financials: true },
  });
  if (!load) throw new Error("P6 sync refused: Load disappeared after lock");
  if (load.financials) {
    // For the one-load compatibility projection, this writer is the authority
    // that keeps Financials.grossRate === LoadCompensation.allocatedGrossCents.
    // Compare that next value against the frozen Trip snapshot before upsert.
    await assertTripCompensationGrossEditableTx(
      tx,
      orgId,
      load.id,
      load.financials.grossRate
    );
  }

  const orderId = legacyOrderId(load.id);
  if (load.orderId != null && load.orderId !== orderId) {
    // Explicit shared/split Orders are governed by the later canonical writer.
    return { orderId: load.orderId, vehicleCount: load.vehicleCount, hasFinancials: !!load.financials };
  }
  const syncOrderMoney = async () => {
    if (!load.financials) return;
    await tx.orderFinancials.upsert({
      where: { orderId },
      create: {
        id: `p6of_${load.id}`, orgId, orderId,
        grossRate: load.financials.grossRate,
        paidAmountCents: load.financials.paidAmountCents,
        invoiceStatus: load.financials.invoiceStatus,
        dueDate: load.financials.dueDate,
        invoiceNumber: load.financials.invoiceNumber,
        invoicedAt: load.financials.invoicedAt,
        sentAt: load.financials.sentAt,
        paidDate: load.financials.paidDate,
        paymentReference: load.financials.paymentReference,
        qboDocId: load.financials.qboDocId,
        qboStatus: load.financials.qboStatus,
        qboSyncedAt: load.financials.qboSyncedAt,
        qboLastError: load.financials.qboLastError,
        qboAttempts: load.financials.qboAttempts,
        qboNextAttemptAt: load.financials.qboNextAttemptAt,
        createdAt: load.createdAt,
        updatedAt: load.updatedAt,
      },
      update: {
        grossRate: load.financials.grossRate,
        paidAmountCents: load.financials.paidAmountCents,
        invoiceStatus: load.financials.invoiceStatus,
        dueDate: load.financials.dueDate,
        invoiceNumber: load.financials.invoiceNumber,
        invoicedAt: load.financials.invoicedAt,
        sentAt: load.financials.sentAt,
        paidDate: load.financials.paidDate,
        paymentReference: load.financials.paymentReference,
        qboDocId: load.financials.qboDocId,
        qboStatus: load.financials.qboStatus,
        qboSyncedAt: load.financials.qboSyncedAt,
        qboLastError: load.financials.qboLastError,
        qboAttempts: load.financials.qboAttempts,
        qboNextAttemptAt: load.financials.qboNextAttemptAt,
        updatedAt: load.updatedAt,
      },
    });
  };

  const desiredVehicles = options.vehicles
    ? [...options.vehicles]
    : legacyVehicleRows(
        load.vehicleCount,
        {
          vehicleInfo: load.vehicleInfo,
          vin: load.vin,
          vehicleType: load.vehicleType,
          vehicleColor: load.vehicleColor,
          vehicleWeight: load.vehicleWeight,
          vehicleDimensions: load.vehicleDimensions,
          vehicleLotNumber: load.vehicleLotNumber,
        },
        load.needsReview
      );
  if (desiredVehicles.length !== load.vehicleCount) {
    throw new Error("P6 sync refused: canonical Vehicle count does not match Load mirror");
  }
  const activeVehicles = await tx.vehicle.findMany({
    where: { orgId, orderId, voidedAt: null },
    select: {
      id: true, position: true, source: true, needsReview: true,
      vehicleInfo: true, rawVin: true, vehicleType: true, vehicleColor: true,
      vehicleWeight: true, vehicleDimensions: true, vehicleLotNumber: true,
    },
  });
  // A scalar/assignment writer owns no canonical vehicle fields. In particular,
  // the flat Load tuple cannot reconstruct any second vehicle. Only an explicit
  // collection may replace existing rows; bootstrap a missing collection only.
  const writeVehicles = options.vehicles !== undefined || activeVehicles.length === 0;
  const orderNeedsReview = load.needsReview ||
    (writeVehicles ? desiredVehicles : activeVehicles).some((vehicle) => vehicle.needsReview);

  await tx.order.upsert({
    where: { id: orderId },
    create: {
      id: orderId,
      orgId,
      externalOrderId: load.loadNumber,
      customerName: load.customerName,
      customerId: load.customerId,
      origin: load.origin,
      destination: load.destination,
      originAddress: load.originAddress,
      originContact: load.originContact,
      originType: load.originType,
      destinationAddress: load.destinationAddress,
      destinationContact: load.destinationContact,
      destinationType: load.destinationType,
      shipperAddress: load.shipperAddress,
      shipperContact: load.shipperContact,
      scheduledPickupDate: load.pickupDate,
      promisedDeliveryDate: load.promisedDeliveryDate,
      dates: load.dates,
      carrierName: load.carrierName,
      carrierContact: load.carrierContact,
      carrierMC: load.carrierMC,
      paymentTerms: load.paymentTerms,
      paymentMethod: load.paymentMethod,
      additionalNotes: load.additionalNotes,
      specialInstructions: load.specialInstructions,
      sourceDocumentKey: load.sourceDocumentKey,
      contentHash: load.contentHash,
      needsReview: orderNeedsReview,
      allocationStatus: load.financials ? "Confirmed" : "Draft",
      createdAt: load.createdAt,
      updatedAt: load.updatedAt,
    },
    update: {
      externalOrderId: load.loadNumber,
      customerName: load.customerName,
      customerId: load.customerId,
      origin: load.origin,
      destination: load.destination,
      originAddress: load.originAddress,
      originContact: load.originContact,
      originType: load.originType,
      destinationAddress: load.destinationAddress,
      destinationContact: load.destinationContact,
      destinationType: load.destinationType,
      shipperAddress: load.shipperAddress,
      shipperContact: load.shipperContact,
      scheduledPickupDate: load.pickupDate,
      promisedDeliveryDate: load.promisedDeliveryDate,
      dates: load.dates,
      carrierName: load.carrierName,
      carrierContact: load.carrierContact,
      carrierMC: load.carrierMC,
      paymentTerms: load.paymentTerms,
      paymentMethod: load.paymentMethod,
      additionalNotes: load.additionalNotes,
      specialInstructions: load.specialInstructions,
      sourceDocumentKey: load.sourceDocumentKey,
      contentHash: load.contentHash,
      needsReview: orderNeedsReview,
      ...(load.financials ? { allocationStatus: "Confirmed" } : {}),
      updatedAt: load.updatedAt,
    },
  });

  if (load.orderId == null) {
    const linked = await tx.load.updateMany({
      where: { id: load.id, orgId, orderId: null },
      data: { orderId },
    });
    if (linked.count !== 1) throw new Error("P6 sync lost the Load.orderId link race");
  }

  const orderLoadCount = await tx.load.count({ where: { orgId, orderId } });
  if (orderLoadCount > 1) {
    // A shared Order's Vehicles and per-Load compensation are canonical. A
    // legacy AR mutation on its commercial Load may mirror Order AR only; it
    // must never flatten the Vehicle set or replace reviewed allocations.
    await syncOrderMoney();
    const reviewVehicleCount = await tx.vehicle.count({
      where: { orgId, orderId, voidedAt: null, needsReview: true },
    });
    await tx.order.update({
      where: { id: orderId },
      data: { needsReview: load.needsReview || reviewVehicleCount > 0 },
    });
    return { orderId, vehicleCount: load.vehicleCount, hasFinancials: !!load.financials };
  }

  const extraVehicles = writeVehicles
    ? activeVehicles.filter((vehicle) => vehicle.position > desiredVehicles.length)
    : [];
  if (
    extraVehicles.some(
      (vehicle) => vehicle.source !== "legacy-count-placeholder" || hasVehicleIdentity(vehicle)
    )
  ) {
    throw new Error("P6 sync refused to truncate a non-placeholder Vehicle");
  }
  // SAF-4a (R1-F1): a placeholder a claim cites is treated as non-placeholder —
  // Claim_orgId_vehicleId_fkey / ClaimDamageLink_orgId_vehicleId_fkey are
  // status-blind RESTRICT, so the deleteMany below would otherwise 23503.
  if (extraVehicles.length > 0) {
    const cited = await countClaimsCitingVehicles(tx, orgId, extraVehicles.map((vehicle) => vehicle.id));
    if (cited > 0) throw new Error("P6 sync refused to truncate a Vehicle cited by a claim");
  }
  if (extraVehicles.length > 0) {
    await tx.vehicle.deleteMany({
      where: { id: { in: extraVehicles.map((vehicle) => vehicle.id) }, orgId, orderId },
    });
  }

  for (const vehicle of writeVehicles ? desiredVehicles : []) {
    const id = legacyVehicleId(load.id, vehicle.position);
    await tx.vehicle.upsert({
      where: { id },
      create: {
        id,
        orgId,
        orderId,
        assignedLoadId: load.id,
        ...vehicle,
        createdAt: load.createdAt,
        updatedAt: load.updatedAt,
      },
      update: {
        assignedLoadId: load.id,
        ...vehicle,
        updatedAt: load.updatedAt,
      },
    });
  }

  if (load.financials) {
    await syncOrderMoney();
    await tx.loadCompensation.upsert({
      where: { loadId: load.id },
      create: {
        id: `p6lc_${load.id}`,
        orgId,
        orderId,
        loadId: load.id,
        allocatedGrossCents: load.financials.grossRate,
        driverPayCents: load.financials.driverPay,
        netProfitCents: load.financials.netProfit,
        createdAt: load.createdAt,
        updatedAt: load.updatedAt,
      },
      update: {
        allocatedGrossCents: load.financials.grossRate,
        driverPayCents: load.financials.driverPay,
        netProfitCents: load.financials.netProfit,
        updatedAt: load.updatedAt,
      },
    });
  }

  return { orderId, vehicleCount: desiredVehicles.length, hasFinancials: !!load.financials };
}

export type DeleteDraftLegacyLoadResult =
  | { ok: true }
  | { ok: false; reason: "NOT_FOUND" | "NOT_DRAFT" | "EXPLICIT_ORDER" }
  | {
      ok: false;
      reason: "HAS_EVIDENCE";
      blockers: DeleteLoadBlockers;
    };

function hasInvoiceEvidence(financials: {
  invoiceStatus: string;
  invoiceNumber: string | null;
  invoicedAt: Date | null;
  invoiceVoidedAt?: Date | null;
  sentAt: Date | null;
  paidDate: Date | null;
  paidAmountCents: number | null;
  paymentReference: string | null;
  qboDocId: string | null;
  qboStatus: string | null;
  qboSyncedAt: Date | null;
  qboLastError: string | null;
  qboAttempts: number;
} | null): boolean {
  if (!financials) return false;
  return (
    financials.invoiceStatus !== "Pending" ||
    financials.invoiceNumber != null ||
    financials.invoicedAt != null ||
    financials.invoiceVoidedAt != null ||
    financials.sentAt != null ||
    financials.paidDate != null ||
    financials.paidAmountCents != null ||
    financials.paymentReference != null ||
    financials.qboDocId != null ||
    financials.qboStatus != null ||
    financials.qboSyncedAt != null ||
    financials.qboLastError != null ||
    financials.qboAttempts > 0
  );
}

/** Physically deletes only a Pending/Cancelled legacy Load with no legal/money evidence. */
export async function deleteDraftLegacyLoadTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<DeleteDraftLegacyLoadResult> {
  const orderIdForLock = legacyOrderId(loadId);
  await tx.$queryRaw`
    SELECT id FROM "Order"
    WHERE id = ${orderIdForLock} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "Load"
    WHERE id = ${loadId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "NOT_FOUND" };

  // Stable lock order: Order, Load, then its legacy money row. The parent lock
  // prevents a concurrent Financials insert through its FK; this row lock
  // prevents an existing Financials update from creating invoice/QBO evidence
  // after the evidence census but before the aggregate is deleted.
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "Financials"
    WHERE "loadId" = ${loadId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;

  const load = await tx.load.findFirst({
    where: { id: loadId, orgId },
    include: { financials: true },
  });
  if (!load) return { ok: false, reason: "NOT_FOUND" };
  // Pending = planning draft; Cancelled = dead record already excluded from all
  // money surfaces. Both are deletable garbage states. Every OTHER status is
  // operational history and stays.
  if (load.status !== "Pending" && load.status !== "Cancelled") {
    return { ok: false, reason: "NOT_DRAFT" };
  }
  if (load.orderId != null && load.orderId !== legacyOrderId(load.id)) {
    return { ok: false, reason: "EXPLICIT_ORDER" };
  }

  const inspectionCount = await tx.loadInspection.count({ where: { orgId, loadId } });
  const checkinCount = await tx.loadCheckin.count({ where: { orgId, loadId } });
  // Source ratecons are the load's own birth certificate, not operational
  // evidence — they orphan harmlessly via Document.loadId onDelete:SetNull
  // (the schema's intended audit trail). Counting them made EVERY paste/upload
  // -born load permanently undeletable (D-2026-0720-2). Only genuine evidence
  // (POD/BOL/remittance/photos, kind "evidence") blocks. `kind` is NOT NULL
  // with a default, so `{ not: }` cannot drop rows here (C-1).
  const documentCount = await tx.document.count({
    where: { orgId, loadId, kind: { not: "ratecon" } }, // prisma-not-ok: kind is non-nullable
  });
  const settlementLineCount = await tx.settlementLine.count({ where: { orgId, loadId } });
  // ANY status: Claim_orgId_loadId_fkey / _vehicleId_fkey are status-blind
  // RESTRICT — "Voided evidence is still historical evidence and its
  // restrictive FK continues to bind" (vehicle-writer.ts:60-61). A LIVE-only
  // count here passed a voided claim through to the FK and 500'd (R1-F2).
  const claimCount = await countClaimsOnLoad(tx, orgId, loadId);
  // ANY archive state: Accident_orgId_loadId_fkey is archive-blind and an
  // archived register row remains retained history. A live-only count would
  // pass an archived accident through to the raw Restrict failure (SAF-6 F3).
  const accidentCount = await tx.accident.count({ where: { orgId, loadId } });
  const dunningEventCount = load.financials
    ? await tx.dunningEvent.count({ where: { orgId, financialsId: load.financials.id } })
    : 0;
  const orderFinancials = load.orderId
    ? await tx.orderFinancials.findUnique({ where: { orderId: load.orderId } })
    : null;
  const blockers = {
    invoice: hasInvoiceEvidence(load.financials) || hasInvoiceEvidence(orderFinancials),
    settlement: load.settledOnSettlementId != null || settlementLineCount > 0,
    inspections: inspectionCount,
    checkins: checkinCount,
    documents: documentCount,
    dunningEvents: dunningEventCount,
    claims: claimCount,
    accidents: accidentCount,
  };
  if (
    blockers.invoice ||
    blockers.settlement ||
    blockers.inspections > 0 ||
    blockers.checkins > 0 ||
    blockers.documents > 0 ||
    blockers.dunningEvents > 0 ||
    blockers.claims > 0 ||
    blockers.accidents > 0
  ) {
    return { ok: false, reason: "HAS_EVIDENCE", blockers };
  }

  const orderId = load.orderId;
  if (orderId) {
    await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
    await tx.order.update({
      where: { id: orderId },
      data: { allocationStatus: "Draft" },
    });
    await tx.vehicle.deleteMany({ where: { orgId, orderId } });
    await tx.loadCompensation.deleteMany({ where: { orgId, orderId, loadId } });
    await tx.orderFinancials.deleteMany({ where: { orgId, orderId } });
  }
  await tx.load.delete({ where: { id: loadId } });
  if (orderId) await tx.order.delete({ where: { id: orderId } });
  return { ok: true };
}
