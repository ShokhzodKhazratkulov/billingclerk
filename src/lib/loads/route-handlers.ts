import { NextRequest, NextResponse } from "next/server";
import { logActionCritical } from "@/lib/audit-critical";
import { clientIp } from "@/lib/client-ip";
import { createLoad, type CreateLoadRejection } from "@/lib/loads/create";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { uniqueViolationField } from "@/lib/unique-violation";
import { isFkViolation } from "@/lib/prisma-errors";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";
import { PAYMENT_ROLE_ERROR_MESSAGE } from "@/lib/payments/payment-permissions";
import { loadCreateSchema, parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { deleteDraftLegacyLoadTx } from "@/lib/p6/legacy-sync";
import { deleteLoadBlockedMessage } from "@/lib/loads/delete-load-blockers";
import {
  effectiveLoadEquipment,
  effectiveLoadEquipmentSource,
} from "@/lib/effective-load-equipment";
import { presentInvoiceDocs } from "@/lib/invoice-gate";
import { invoiceDocumentFactsWithExternalEvidence as invoiceDocumentFacts } from "@/lib/external-inspection/invoice-facts";

export { syncLegacyLoadAggregateTx } from "@/lib/p6/legacy-sync";

export function uniqueViolationResponse(error: unknown): NextResponse | null {
  const field = uniqueViolationField(error);
  if (!field) return null;
  const message =
    field === "document"
      ? "This exact document was already uploaded — that load is already in your ledger."
      : `That ${field} is already used in your organization. Use a different one.`;
  return NextResponse.json({ error: message }, { status: 409 });
}

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const loads = await withOrg(org.orgId, async (tx) => {
      const rows = await tx.load.findMany({
        where: { orgId: org.orgId },
        include: {
          financials: true,
          compensation: true,
          order: {
            include: {
              financials: true,
              _count: { select: { loads: true } },
              vehicles: {
                where: { voidedAt: null },
                orderBy: { position: "asc" },
                select: {
                  id: true,
                  orderId: true,
                  assignedLoadId: true,
                  position: true,
                  vehicleInfo: true,
                  rawVin: true,
                  normalizedVin: true,
                  vehicleType: true,
                  vehicleColor: true,
                  vehicleWeight: true,
                  vehicleDimensions: true,
                  vehicleLotNumber: true,
                  source: true,
                  needsReview: true,
                  updatedAt: true,
                },
              },
            },
          },
          // The dispatch client uses this state only to explain why a driver
          // reassignment is locked before it starts an optimistic drag. The PUT
          // guard below remains authoritative and re-reads the workflow in the
          // mutation transaction.
          driverWorkflow: { select: { state: true } },
          driver: {
            select: {
              id: true,
              name: true,
              truckId: true,
              trailerId: true,
              truck: { select: { id: true, unitNumber: true } },
              trailer: { select: { id: true, unitNumber: true } },
            },
          },
          // Trip equipment overrides the driver's current profile links. A
          // direct load has no active TripLoad and falls through to Driver.
          tripLoads: {
            where: { removedAt: null },
            take: 1,
            select: {
              trip: {
                select: {
                  id: true,
                  tripNumber: true,
                  truckId: true,
                  trailerId: true,
                  truck: { select: { id: true, unitNumber: true } },
                  trailer: { select: { id: true, unitNumber: true } },
                },
              },
            },
          },
          customer: {
            select: {
              id: true,
              name: true,
              contactName: true,
              email: true,
              phone: true,
              mcNumber: true,
              address: true,
              status: true,
              requiredInvoiceDocs: true,
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        // A join avoids concurrent relation queries on withOrg's single tx client.
        relationLoadStrategy: "join",
      });
      // ACC-2 evidence stays OUT of the include-heavy all-loads join. A live
      // PG18 fork measurement over 1,651 loads showed that adding Document and
      // LoadInspection as per-row lateral aggregates increased this projection
      // from ~20 ms to ~1.34 s. Two sequential set reads keep withOrg's one
      // transaction client safe (no concurrent pg queries) and fetch only facts
      // capable of satisfying a gate: rate confirmations and completed
      // inspections. Raw storage keys are consumed server-side and never sent.
      const rateConfirmationDocs = rows.length === 0 ? [] : await tx.document.findMany({
        where: { orgId: org.orgId, OR: [
          { kind: "ratecon" },
          { kind: "evidence", externalInspectionEvidence: { path: ["version"], equals: 1 } },
        ] },
        select: { id: true, loadId: true, kind: true, externalInspectionEvidence: true },
      });
      const completedInspections = rows.length === 0 ? [] : await tx.loadInspection.findMany({
        where: { orgId: org.orgId, status: "Completed" },
        select: {
          loadId: true,
          status: true,
          pickupSignedAt: true,
          deliverySignedAt: true,
          consignorSignatureKey: true,
          pickupDriverSignatureKey: true,
          consigneeSignatureKey: true,
        },
      });
      const lineLoadIds = rows.length === 0 ? [] : await tx.settlementLine.findMany({
        where: {
          orgId: org.orgId,
          kind: "load",
          loadId: { in: rows.map(({ id }) => id) },
          settlement: { status: { in: ["Draft", "Finalized", "Paid"] } },
        },
        select: { loadId: true },
        distinct: ["loadId"],
      });
      const loadIdsWithLines = new Set(lineLoadIds.flatMap(({ loadId }) =>
        loadId == null ? [] : [loadId]
      ));
      const documentsByLoadId = new Map<string, typeof rateConfirmationDocs>();
      for (const document of rateConfirmationDocs) {
        if (!document.loadId) continue;
        const existing = documentsByLoadId.get(document.loadId);
        if (existing) existing.push(document);
        else documentsByLoadId.set(document.loadId, [document]);
      }
      const inspectionsByLoadId = new Map<string, typeof completedInspections>();
      for (const inspection of completedInspections) {
        const existing = inspectionsByLoadId.get(inspection.loadId);
        if (existing) existing.push(inspection);
        else inspectionsByLoadId.set(inspection.loadId, [inspection]);
      }
      return rows.map((load) => {
        const activeTrip = load.tripLoads?.[0]?.trip;
        const effectiveEquipment = effectiveLoadEquipment({
          trip: activeTrip,
          driver: load.driver,
        });
        return {
          ...load,
          invoiceDocs: {
            required: load.customer?.requiredInvoiceDocs ?? [],
            present: presentInvoiceDocs(invoiceDocumentFacts({
              id: load.id,
              cargoInspectionPolicy: load.cargoInspectionPolicy,
              vin: load.vin,
              assignedVehicles: load.order?.vehicles.filter((vehicle) => vehicle.assignedLoadId === load.id) ?? [],
              sourceDocumentKey: load.sourceDocumentKey,
              documents: documentsByLoadId.get(load.id) ?? [],
              inspections: inspectionsByLoadId.get(load.id) ?? [],
            })),
          },
          tripLoads: undefined,
          tripId: activeTrip?.id ?? null,
          tripNumber: activeTrip?.tripNumber ?? null,
          ...effectiveEquipment,
          equipmentSource: effectiveLoadEquipmentSource({ trip: activeTrip }),
          hasSettlementLine: loadIdsWithLines.has(load.id),
        };
      });
    });
    return NextResponse.json(loads, {
      headers: {
        "Cache-Control": "private, no-cache, must-revalidate",
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.loads.GET" });
    return NextResponse.json({ error: "Failed to fetch loads" }, { status: 500 });
  }
}

function createLoadRejectionResponse(reason: CreateLoadRejection): NextResponse {
  switch (reason) {
    case "COLLECTION_AMOUNT_REQUIRED":
      return NextResponse.json({ error: "Enter the amount to collect at pickup." }, { status: 400 });
    case "MISSING_CUSTOMER":
      return NextResponse.json(
        { error: "Customer/broker name is required" },
        { status: 400 }
      );
    case "INVALID_SOURCE_DOCUMENT":
      return NextResponse.json(
        { error: "Invalid source document reference" },
        { status: 400 }
      );
    case "SOURCE_DOCUMENT_UNAVAILABLE":
      return NextResponse.json(
        {
          error:
            "The uploaded rate confirmation is no longer available for this load. Parse it again before saving.",
        },
        { status: 409 }
      );
    case "SOURCE_DOCUMENT_VEHICLE_MISMATCH":
      return NextResponse.json(
        {
          error:
            "The uploaded rate confirmation has multiple parsed vehicles, but this save request did not include them. Refresh the parsed form and try again.",
        },
        { status: 409 }
      );
    case "SOURCE_DOCUMENT_REVIEW_REQUIRED":
      return NextResponse.json({ error: "Resolve the conflicting carrier rates or missing vehicle manifest, complete every vehicle's identity, and record how you verified the source before saving.", code: "SOURCE_DOCUMENT_REVIEW_REQUIRED" }, { status: 409 });
    case "INVALID_PICKUP_DATE":
      return NextResponse.json(
        { error: "Pickup date is not a valid date" },
        { status: 400 }
      );
    case "DRIVER_NOT_FOUND":
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    case "COD_INVOICE_LIFECYCLE":
      return NextResponse.json(
        {
          error:
            "Driver collection load — it cannot enter the invoice lifecycle. Use Pending, or Paid once the cash is collected.",
        },
        { status: 400 }
      );
    case "PAID_AMOUNT_REQUIRED":
      return NextResponse.json(
        {
          error:
            "Marking an invoice Paid requires the amount received (paidAmountCents).",
        },
        { status: 400 }
      );
    case "PAID_ROLE_BLOCKED":
      return NextResponse.json(
        { error: PAYMENT_ROLE_ERROR_MESSAGE },
        { status: 403 }
      );
    case "LOAD_TRIP_OWNED":
      return NextResponse.json(
        { error: "This load belongs to a trip and cannot also be dispatched directly." },
        { status: 409 }
      );
    case "TRIP_LOCATION_RECEIPT_INVALID":
      return NextResponse.json(
        {
          error:
            "The reviewed Trip addresses changed or expired. Return to Trip planning and select both street addresses again.",
        },
        { status: 409 }
      );
    case "BLOCKED_BROKER":
      return NextResponse.json(
        {
          error:
            "This broker is blocked. Unblock them in Contact Book to book loads.",
        },
        { status: 409 }
      );
    case "CREDIT_LIMIT_BLOCKED":
      return NextResponse.json(
        {
          error:
            "This load would exceed the broker credit limit. Post any received payments or change the credit policy before booking.",
          code: "CUSTOMER_CREDIT_LIMIT",
        },
        { status: 409 }
      );
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = parseOr400(loadCreateSchema, await request.json());
    if (body instanceof NextResponse) return body;

    const result = await createLoad({
      actor: org,
      body,
      audit: {
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
    });
    if (!result.ok) return createLoadRejectionResponse(result.reason);

    return NextResponse.json(result.load);
  } catch (error) {
    const cutover = paymentCutoverResponse(error);
    if (cutover) return cutover;
    if (error instanceof MoneyError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const duplicate = uniqueViolationResponse(error);
    if (duplicate) return duplicate;
    captureError(error, { scope: "api.loads.POST" });
    return NextResponse.json({ error: "Failed to create load" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });

    const deletion = await withOrg(org.orgId, async (tx) => {
      const deleted = await deleteDraftLegacyLoadTx(tx, org.orgId, id);
      if (!deleted.ok) return deleted;
      await logActionCritical(
        org,
        {
          action: "load.delete",
          entityType: "Load",
          entityId: id,
          route: "DELETE /api/loads",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return deleted;
    });
    if (!deletion.ok && deletion.reason === "NOT_FOUND") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (!deletion.ok) {
      const error =
        deletion.reason === "NOT_DRAFT"
          ? "Only Pending or Cancelled loads can be deleted. Preserve operational history instead."
          : deletion.reason === "HAS_EVIDENCE"
            ? deleteLoadBlockedMessage(deletion.blockers)
            : "A load on an explicit shared Order cannot be deleted through the legacy endpoint.";
      return NextResponse.json({ error }, { status: 409 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    // SAF-4a/SAF-6 (C-28): the belt under the blocker's braces. The typed
    // blocker fires first in every measured path; if a raw path still meets a
    // Claim or Accident RESTRICT FK this is a truthful count-free 409, never a
    // fabricated claim/accident count and never a 500.
    if (isFkViolation(error)) {
      return NextResponse.json(
        {
          error: "This load has claim or accident history and can't be deleted (referential guard).",
          // Distinguishes the raw FK backstop from the blocker's own refusal
          // so a test can tell WHICH wall refused (C-29/C-62). The code names
          // neither FK because PG18 may surface either as a code-less adapter
          // error and the shared classifier deliberately maps both.
          code: "retained_history_restrict_fk",
        },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.loads.DELETE" });
    return NextResponse.json({ error: "Failed to delete load" }, { status: 500 });
  }
}
