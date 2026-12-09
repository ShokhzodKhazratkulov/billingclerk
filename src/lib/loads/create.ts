import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { calculateDueDate, resolveDueDatePatch } from "@/lib/date-utils";
import { isBilled, BILLED_UNPAID_INVOICE_STATUSES } from "@/lib/invoice-status";
import { logActionCritical } from "@/lib/audit-critical";
import { resolveCustomerId } from "@/lib/customer";
import { scheduleLoadLaneResolution } from "@/lib/geocode-load-schedule";
import { scheduleLoadMilesBackfill } from "@/lib/mileage/resolve";
import { parsedVehicleExpectedCount } from "@/lib/ingestion/parsed-document-normalization";
import { sourceReviewRequired, hasMissingManifest, hasReviewedVehicleIdentity, paymentMethodValues } from "@/lib/ingestion/document-review";
import { normalizeDollarInput, settle, settleManual, toCents } from "@/lib/money";
import { observeWarning } from "@/lib/observe";
import type { OrgSession } from "@/lib/require-auth";
import { isOrgNamespacedKey } from "@/lib/storage";
import { scheduleNewLoadAssignmentNotification } from "@/lib/mobile/load-assignment-server";
import { syncLegacyLoadAggregateTx } from "@/lib/p6/legacy-sync";
import { normalizeVehicleCollection, type NormalizedVehicleInput } from "@/lib/p6/vehicle-contract";
import type { loadCreateSchema } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { loadEquipmentSnapshot } from "@/lib/driver-equipment";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import { verifyTripLocationReceipt } from "@/lib/trips/location-receipt";
import { postPayment } from "@/lib/payments/post-payment";
import { canManagePaymentState } from "@/lib/payments/payment-permissions";
import {
  evaluateCustomerCreditForLoadTx,
} from "@/lib/credit-limit-server";
import type { CustomerCreditDecision } from "@/lib/credit-limit";

type CreateLoadInput = z.output<typeof loadCreateSchema>;

class BlockedBrokerRollback extends Error {}
class SourceDocumentRollback extends Error {}
class CreditLimitRollback extends Error {}

export type CreateLoadRejection =
  | "COLLECTION_AMOUNT_REQUIRED"
  | "MISSING_CUSTOMER"
  | "INVALID_SOURCE_DOCUMENT"
  | "SOURCE_DOCUMENT_UNAVAILABLE"
  | "SOURCE_DOCUMENT_VEHICLE_MISMATCH"
  | "SOURCE_DOCUMENT_REVIEW_REQUIRED"
  | "INVALID_PICKUP_DATE"
  | "DRIVER_NOT_FOUND"
  | "COD_INVOICE_LIFECYCLE"
  | "PAID_ROLE_BLOCKED"
  | "PAID_AMOUNT_REQUIRED"
  | "LOAD_TRIP_OWNED"
  | "TRIP_LOCATION_RECEIPT_INVALID"
  | "BLOCKED_BROKER"
  | "CREDIT_LIMIT_BLOCKED";

export type CreateLoadResult =
  | {
      ok: true;
      load: Prisma.LoadGetPayload<{ include: { financials: true } }>;
    }
  | { ok: false; reason: CreateLoadRejection };

interface CreateLoadOptions {
  actor: OrgSession;
  body: CreateLoadInput;
  audit: {
    ip?: string;
    userAgent?: string;
  };
}

function sourceDocumentVehicleMismatch(input: {
  bodyVehicles: CreateLoadInput["vehicles"];
  normalizedVehicles: readonly NormalizedVehicleInput[];
  parsedData: unknown;
  removalReason: string | null | undefined;
}): { parsedDetailCount: number; payloadDetailCount: number; hasVersionedArray: boolean } | null {
  const parsedDetailCount = parsedVehicleExpectedCount(input.parsedData);
  if (parsedDetailCount < 2) return null;
  const hasVersionedArray = Array.isArray(input.bodyVehicles);
  const payloadDetailCount = input.normalizedVehicles.filter(
    (vehicle) => vehicle.source !== "legacy-count-placeholder"
  ).length;
  if (
    (!hasVersionedArray || payloadDetailCount < parsedDetailCount) &&
    (input.removalReason?.trim().length ?? 0) < 3
  ) {
    return { parsedDetailCount, payloadDetailCount, hasVersionedArray };
  }
  return null;
}

function receiptTextMatches(
  provided: string | null | undefined,
  canonical: string | null
): boolean {
  return (provided ?? null) === canonical;
}

function permanentTripLocations(input: {
  receipts: CreateLoadInput["tripLocationReceipts"];
  actor: Pick<OrgSession, "orgId" | "userId">;
  origin: string | null | undefined;
  destination: string | null | undefined;
  originAddress: string | null | undefined;
  destinationAddress: string | null | undefined;
}) {
  if (!input.receipts) return null;
  const expected = { orgId: input.actor.orgId, userId: input.actor.userId };
  const pickup = verifyTripLocationReceipt(input.receipts.pickup, expected);
  const delivery = verifyTripLocationReceipt(input.receipts.delivery, expected);
  if (
    !pickup.ok ||
    !delivery.ok ||
    pickup.storage !== "permanent" ||
    delivery.storage !== "permanent" ||
    !receiptTextMatches(input.origin, pickup.location.name) ||
    !receiptTextMatches(input.destination, delivery.location.name) ||
    !receiptTextMatches(input.originAddress, pickup.location.address) ||
    !receiptTextMatches(input.destinationAddress, delivery.location.address)
  ) {
    return "INVALID" as const;
  }
  return { pickup: pickup.location, delivery: delivery.location };
}

export async function createLoad({
  actor,
  body,
  audit,
}: CreateLoadOptions): Promise<CreateLoadResult> {
  const {
    financials,
    loadId,
    customerName,
    origin,
    destination,
    status,
    paymentTerms,
    declaredVehicleCount,
    vehicles,
    vehicleInfo,
    vin,
    vehicleCount,
    vehicleRemovalReason,
    sourceReviewReason,
    tripLocationReceipts,
    ...rest
  } = body;

  const normalizedVehicles = normalizeVehicleCollection({
    vehicles,
    declaredVehicleCount,
    legacyVehicleCount: vehicleCount,
    legacyFields: { vehicleInfo, vin },
    source: Array.isArray(vehicles) ? "manual" : "legacy-flat",
  });
  const primaryVehicle = normalizedVehicles[0];

  // Broker name is required on the web path because it feeds the Customer
  // upsert. The bot ingestion path deliberately retains its own fallback.
  if (!customerName?.trim()) {
    return { ok: false, reason: "MISSING_CUSTOMER" };
  }

  const trustedLocations = permanentTripLocations({
    receipts: tripLocationReceipts,
    actor,
    origin,
    destination,
    originAddress: rest.originAddress,
    destinationAddress: rest.destinationAddress,
  });
  if (trustedLocations === "INVALID") {
    return { ok: false, reason: "TRIP_LOCATION_RECEIPT_INVALID" };
  }

  const loadData: Omit<Prisma.LoadUncheckedCreateInput, "orgId"> = {
    customerName: customerName.trim(),
    origin: trustedLocations?.pickup.name ?? origin ?? "Unknown",
    destination: trustedLocations?.delivery.name ?? destination ?? "Unknown",
    loadNumber: loadId || body.loadNumber,
    status: status || "Pending",
    paymentTerms: paymentTerms || body.paymentTerms,
  };

  // Omission preserves the database default (BILL).
  const isCod = isDriverCollectionMethod(rest.paymentMethod);
  if (rest.paymentMethod === "COP" && rest.collectionAmountCents == null) return { ok: false, reason: "COLLECTION_AMOUNT_REQUIRED" };
  loadData.collectionAmountCents = rest.collectionAmountCents;
  loadData.collectionPayer = rest.collectionPayer;
  loadData.collectionInstrument = rest.collectionInstrument;
  if (rest.paymentMethod) loadData.paymentMethod = rest.paymentMethod;

  if (rest.driverAssigned) loadData.driverAssigned = rest.driverAssigned;
  if (rest.carrierName) loadData.carrierName = rest.carrierName;
  loadData.vehicleInfo = primaryVehicle.vehicleInfo;
  loadData.vin = primaryVehicle.rawVin;
  if (rest.sourceDocumentKey) {
    if (!isOrgNamespacedKey(rest.sourceDocumentKey, actor.orgId)) {
      return { ok: false, reason: "INVALID_SOURCE_DOCUMENT" };
    }
    loadData.sourceDocumentKey = rest.sourceDocumentKey;
  }
  if (rest.contentHash) loadData.contentHash = rest.contentHash;
  if (rest.carrierMC) loadData.carrierMC = rest.carrierMC;
  if (rest.originAddress) loadData.originAddress = rest.originAddress;
  if (rest.destinationAddress) loadData.destinationAddress = rest.destinationAddress;
  if (rest.specialInstructions) loadData.specialInstructions = rest.specialInstructions;
  loadData.vehicleCount = normalizedVehicles.length;
  if (trustedLocations) {
    loadData.originAddress = trustedLocations.pickup.address;
    loadData.originType = trustedLocations.pickup.locationType;
    loadData.originLat = trustedLocations.pickup.latitude;
    loadData.originLng = trustedLocations.pickup.longitude;
    loadData.destinationAddress = trustedLocations.delivery.address;
    loadData.destinationType = trustedLocations.delivery.locationType;
    loadData.destLat = trustedLocations.delivery.latitude;
    loadData.destLng = trustedLocations.delivery.longitude;
  }

  // Preserve the established date behavior: invalid promised/delivery dates are
  // skipped, while an invalid pickup date rejects creation.
  for (const key of ["promisedDeliveryDate", "pickupDate", "deliveryDate"] as const) {
    if (rest[key]) {
      const date = new Date(rest[key] as string);
      if (!Number.isNaN(date.getTime())) {
        loadData[key] = date;
      } else if (key === "pickupDate") {
        return { ok: false, reason: "INVALID_PICKUP_DATE" };
      }
    }
  }
  // Miles precedence: a number supplied here came off the rate-con (OCR) or was
  // typed by a human, and ALWAYS wins over an automatic lookup. When it's
  // absent, the lane lookup fires after commit (see backfillLoadMiles below) —
  // never inline, so a load write can't block on a third-party HTTP call.
  if (rest.distanceMiles != null) {
    loadData.distanceMiles = rest.distanceMiles;
    loadData.milesSource = rest.milesSource === "manual" ? "manual" : "stated";
  }

  // The wire sends dollars; money.ts is the only cents/settlement authority.
  const grossCents = toCents(financials?.grossRate ?? body.grossRate);
  const driverId = rest.driverId || body.driverId;
  // Pre-generate the database identity so the ownership advisory lock can be
  // the first database statement in the transaction. The operator-facing
  // loadId/loadNumber remains a separate field.
  const databaseLoadId = randomUUID();

  // COD loads stay off the AR books, including when an explicit due date is sent.
  let initialDueDate = isCod
    ? undefined
    : (resolveDueDatePatch(financials?.dueDate) ?? undefined);
  if (!isCod && status === "Delivered" && !initialDueDate && paymentTerms) {
    initialDueDate = calculateDueDate(new Date(), paymentTerms);
  }

  const initialInvoiceStatus =
    (financials?.invoiceStatus || body.invoiceStatus) || "Pending";
  if (
    isCod &&
    (BILLED_UNPAID_INVOICE_STATUSES as readonly string[]).includes(initialInvoiceStatus)
  ) {
    return { ok: false, reason: "COD_INVOICE_LIFECYCLE" };
  }

  const createBilled = isBilled(null, initialInvoiceStatus);
  let createPaidAmountCents: number | undefined;
  if (initialInvoiceStatus === "Paid") {
    if (!canManagePaymentState(actor.role)) {
      return { ok: false, reason: "PAID_ROLE_BLOCKED" };
    }
    // An empty string is absent, never zero dollars.
    const amountSent =
      financials?.paidAmountCents != null && financials.paidAmountCents !== "";
    if (!amountSent) {
      return { ok: false, reason: "PAID_AMOUNT_REQUIRED" };
    }
    createPaidAmountCents = toCents(financials.paidAmountCents);
  }
  if (!isCod && createBilled && !initialDueDate) {
    initialDueDate = calculateDueDate(new Date(), paymentTerms ?? "net 30");
  }

  const newLoad = await withOrg(actor.orgId, async (tx) => {
    await takeLoadOwnerLock(tx, actor.orgId, databaseLoadId);
    // A fresh UUID cannot normally have a membership. The in-lock re-read is
    // deliberate: both ownership writers follow the same fail-closed protocol.
    if (driverId && await readActiveTripOwner(tx, actor.orgId, databaseLoadId)) {
      return "TRIP_OWNED" as const;
    }
    let sourceParsedVehicleCount: number | undefined;
    let creditDecision: CustomerCreditDecision | null = null;
    let driver = null;
    if (driverId) {
      // Driver is the source for margin + equipment. Lock before the
      // authoritative read so a concurrent profile change cannot produce a
      // stale rig snapshot on the newly inserted Load.
      await lockLoadDriverRowsTx(tx, actor.orgId, [driverId]);
      driver = await tx.driver.findFirst({
        where: { id: driverId, orgId: actor.orgId, status: "Active" },
      });
      if (!driver) return "DRIVER_NOT_FOUND" as const;
      loadData.driverId = driverId;
      Object.assign(loadData, loadEquipmentSnapshot(driver));
    }

    // resolveCustomerId may enrich an existing customer's empty email. Reject
    // an already-blocked broker before calling it so a failed booking is read-only.
    const existingBroker = await tx.customer.findUnique({
      where: {
        orgId_name: {
          orgId: actor.orgId,
          name: loadData.customerName,
        },
      },
      select: { status: true },
    });
    if (existingBroker?.status === "Blocked") return "BLOCKED" as const;

    const { grossRate, driverPay, netProfit } =
      driver && driver.marginPercent > 0
        ? settle(grossCents, driver.marginPercent)
        : settleManual(grossCents, toCents(financials?.driverPay));

    const broker = await resolveCustomerId(
      actor.orgId,
      loadData.customerName,
      tx,
      rest.brokerEmail
    );
    loadData.customerId = broker?.id ?? null;

    // A READ COMMITTED transaction can observe a status change after the preflight.
    // Throw here so any resolver enrichment rolls back with the rejected booking.
    if (broker?.status === "Blocked") throw new BlockedBrokerRollback();

    // ACC-10 lock order is Load ownership -> Driver rows -> Customer credit.
    // The per-customer advisory lock remains held through this transaction's
    // Load insert/commit, so two simultaneous bookings cannot both evaluate the
    // same pre-create exposure and slip past block mode.
    if (broker) {
      creditDecision = await evaluateCustomerCreditForLoadTx(tx, {
        orgId: actor.orgId,
        customerId: broker.id,
        newLoadCents: grossRate,
      });
      if (creditDecision?.verdict === "block") throw new CreditLimitRollback();
    }

    // Web upload stores extraction uncertainty on its unclaimed Document first.
    // Copy that server-owned flag onto the Load so the dispatch review queue can
    // see it; never trust a client-supplied boolean for this workflow state.
    if (loadData.sourceDocumentKey) {
      const sourceDocument = await tx.document.findFirst({
        where: {
          orgId: actor.orgId,
          key: loadData.sourceDocumentKey,
          loadId: null,
        },
        select: { id: true, sha256: true, needsReview: true, parsedData: true },
      });
      // A returned upload key is not evidence by itself. The org-scoped,
      // unclaimed Document row is the server-owned parse snapshot and the
      // multi-vehicle integrity boundary. Missing also covers an already-linked
      // key without disclosing whether another load claimed it.
      if (!sourceDocument) return "SOURCE_DOCUMENT_UNAVAILABLE" as const;
      if (sourceReviewRequired(sourceDocument.parsedData) && (
        (sourceReviewReason?.trim().length ?? 0) < 3 ||
        (paymentMethodValues(sourceDocument.parsedData).length > 1 && !rest.paymentMethod) ||
        !normalizeDollarInput(financials?.grossRate ?? body.grossRate) ||
        (hasMissingManifest(sourceDocument.parsedData) && !normalizedVehicles.every(hasReviewedVehicleIdentity))
      )) return "SOURCE_DOCUMENT_REVIEW_REQUIRED" as const;
      // The Document is the server-owned byte receipt. Never let a stale or
      // malicious client choose a different dedup/provenance hash for its load.
      loadData.contentHash = sourceDocument.sha256;
      sourceParsedVehicleCount = parsedVehicleExpectedCount(sourceDocument?.parsedData);
      const mismatch = sourceDocumentVehicleMismatch({
        bodyVehicles: vehicles,
        normalizedVehicles,
        parsedData: sourceDocument?.parsedData,
        removalReason: vehicleRemovalReason,
      });
      if (mismatch) {
        observeWarning("loads.create.ratecon_multi_vehicle_payload_mismatch", {
          scope: "loads.create.rateconContract",
          extra: {
            orgId: actor.orgId,
            sourceDocumentId: sourceDocument?.id,
            clientSchemaVersion: rest.schemaVersion,
            payloadVehicleCount: normalizedVehicles.length,
            buildCommit: process.env.VERCEL_GIT_COMMIT_SHA,
            ...mismatch,
          },
        });
        return "SOURCE_DOCUMENT_VEHICLE_MISMATCH" as const;
      }
      if (sourceDocument?.needsReview) loadData.needsReview = true;
      if (vehicleRemovalReason?.trim()) loadData.needsReview = true;
    }

    const created = await tx.load.create({
      data: {
        id: databaseLoadId,
        ...loadData,
        orgId: actor.orgId,
        financials:
          financials || body.grossRate || initialDueDate
            ? {
                create: {
                  orgId: actor.orgId,
                  grossRate,
                  driverPay,
                  netProfit,
                  // A newly-created Paid request must still transition THROUGH
                  // the canonical ledger recompute so paidDate is stamped by the
                  // single authority. Creating the cache row as already Paid
                  // would make recompute see no transition and leave paidDate
                  // null. BILL starts billed; COD starts Pending (never billed).
                  invoiceStatus:
                    initialInvoiceStatus === "Paid"
                      ? (isCod ? "Pending" : "Invoiced")
                      : initialInvoiceStatus,
                  dueDate: initialDueDate,
                  ...(createBilled && !isCod ? { invoicedAt: new Date() } : {}),
                  ...(initialInvoiceStatus === "Sent" ? { sentAt: new Date() } : {}),
                },
              }
            : undefined,
      },
      include: { financials: true },
    });

    if (
      initialInvoiceStatus === "Paid" &&
      createPaidAmountCents !== undefined &&
      created.financials
    ) {
      await postPayment(tx, actor.orgId, {
        requestId: `load-create:${databaseLoadId}:paid`,
        financialsId: created.financials.id,
        amountCents: createPaidAmountCents,
        direction: "receipt",
        method: isCod ? "cod" : "unknown",
        referenceNumber: financials?.paymentReference,
        receivedDate: new Date(),
        actorKind: "user",
        postedByUserId: actor.userId,
        postedByEmail: actor.email,
      });
      created.financials = await tx.financials.findFirstOrThrow({
        where: { id: created.financials.id, orgId: actor.orgId },
      });
    }

    await syncLegacyLoadAggregateTx(tx, actor.orgId, created.id, {
      vehicles: normalizedVehicles,
    });

    // Link only the unclaimed Document named by the already validated org key.
    if (loadData.sourceDocumentKey) {
      const linked = await tx.document.updateMany({
        where: {
          orgId: actor.orgId,
          key: loadData.sourceDocumentKey,
          loadId: null,
        },
        data: { loadId: created.id },
      });
      if (linked.count !== 1) throw new SourceDocumentRollback();
    }

    await logActionCritical(
      actor,
      {
        action: "load.create",
        entityType: "Load",
        entityId: created.id,
        route: "POST /api/loads",
        ip: audit.ip,
        userAgent: audit.userAgent,
        changes: {
          after: {
            vehicleCount: normalizedVehicles.length,
            ...(sourceReviewReason ? { sourceReviewReason, approvedGrossCents: created.financials?.grossRate ?? null } : {}),
            paymentMethod: loadData.paymentMethod ?? "BILL",
            status: loadData.status,
            ...(creditDecision?.verdict === "warn"
              ? {
                  creditLimit: {
                    verdict: creditDecision.verdict,
                    exposureCents: creditDecision.exposureCents,
                    limitCents: creditDecision.limitCents,
                    overByCents: creditDecision.overByCents,
                    asOf: creditDecision.asOf,
                  },
                }
              : {}),
          },
          ...(vehicleRemovalReason?.trim()
            ? {
                vehicleCorrection: {
                  parsedVehicleCount: sourceParsedVehicleCount,
                  savedVehicleCount: normalizedVehicles.length,
                  reason: vehicleRemovalReason.trim(),
                },
              }
            : {}),
        },
      },
      tx
    );

    return created;
  }).catch((error: unknown) => {
    if (error instanceof BlockedBrokerRollback) return "BLOCKED" as const;
    if (error instanceof CreditLimitRollback) return "CREDIT_LIMIT_BLOCKED" as const;
    if (error instanceof SourceDocumentRollback) return "SOURCE_DOCUMENT_UNAVAILABLE" as const;
    throw error;
  });

  if (newLoad === "BLOCKED") {
    return { ok: false, reason: "BLOCKED_BROKER" };
  }
  if (newLoad === "DRIVER_NOT_FOUND") {
    return { ok: false, reason: "DRIVER_NOT_FOUND" };
  }
  if (newLoad === "TRIP_OWNED") {
    return { ok: false, reason: "LOAD_TRIP_OWNED" };
  }
  if (newLoad === "SOURCE_DOCUMENT_VEHICLE_MISMATCH") {
    return { ok: false, reason: "SOURCE_DOCUMENT_VEHICLE_MISMATCH" };
  }
  if (newLoad === "SOURCE_DOCUMENT_UNAVAILABLE") {
    return { ok: false, reason: "SOURCE_DOCUMENT_UNAVAILABLE" };
  }
  if (newLoad === "SOURCE_DOCUMENT_REVIEW_REQUIRED") {
    return { ok: false, reason: "SOURCE_DOCUMENT_REVIEW_REQUIRED" };
  }
  if (newLoad === "CREDIT_LIMIT_BLOCKED") {
    return { ok: false, reason: "CREDIT_LIMIT_BLOCKED" };
  }

  // Best-effort notification stays outside and after the committed transaction.
  if (newLoad.driverId) {
    scheduleNewLoadAssignmentNotification({
      orgId: actor.orgId,
      previousDriverId: null,
      load: newLoad,
    });
  }

  // Automatic lane mileage + coordinates, strictly post-commit: the load is
  // already saved, so a slow or dead provider can only mean "no miles/pins
  // yet", never a failed create. One SERIALIZED chain (miles → geocode) so a
  // single create never fires concurrent Nominatim requests; backfillLoadMiles
  // no-ops when the rate-con stated miles, and the geocode half reads the
  // LaneDistance cache the miles half just populated.
  if (trustedLocations) {
    // Geocoding v6 permanent facts are already authoritative. Re-running the
    // temporary Nominatim coordinate backfill could erase or move them; only
    // the independent mileage backfill remains useful.
    scheduleLoadMilesBackfill(actor.orgId, newLoad.id);
  } else {
    scheduleLoadLaneResolution(actor.orgId, newLoad.id);
  }

  return { ok: true, load: newLoad };
}
