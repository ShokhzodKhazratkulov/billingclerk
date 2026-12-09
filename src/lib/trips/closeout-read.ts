import "server-only";
import { getRequiredPtiTripTasks } from "@/lib/pti-operation-tasks";
import { isDriverCollectionMethod, collectionReportMatchesStage, collectionStageForMethod } from "@/lib/collection-method";

import type { Prisma } from "@prisma/client";
import type { TripCloseoutIssue, TripCloseoutSummary } from "./types";
import { parseExternalInspectionPolicy, externalInspectionVehicleIdentitySchema, sameVehicleIdentities } from "@/lib/external-inspection/contract";
import { invoiceDocumentFactsWithExternalEvidence } from "@/lib/external-inspection/invoice-facts";
import { normalizeVin } from "@/lib/p6/vehicle-contract";
import { waivedVehicles } from "@/lib/mobile/inspection-gate";

const closeoutSelect = {
  // The Trip's own id is load-bearing here: a CodCollection is Load-grain and
  // carries its OWN delivery authority, so counting one requires knowing which
  // Trip is being closed out (the mobile custody gate already compares
  // codCollection.tripId to the Trip — this read must speak the same language).
  id: true,
  actualMiles: true,
  movements: {
    where: { removedAt: null },
    select: { id: true, loadId: true, status: true },
  },
  ptiInspections: {
    where: { status: "Completed" },
    select: {
      id: true,
      defects: {
        where: { severity: "OutOfService", status: "Open" },
        select: { id: true },
      },
    },
  },
  tripLoads: {
    where: { removedAt: null },
    select: {
      loadId: true,
      load: {
        select: {
          id: true, vin: true, driverId: true, cargoInspectionPolicy: true,
          loadNumber: true,
          assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true, vehicleInfo: true } },
          externalInspectionAttestations: { orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 1,
            select: { id: true, driverId: true, providerId: true, policyVersion: true, response: true, reason: true, vehicleIdentities: true } },
          documents: { select: { id: true, kind: true, externalInspectionEvidence: true } },
          paymentMethod: true,
          codCollection: { select: { amountCents: true, collectionStage: true, tripId: true } },
          inspections: {
            where: { status: "Completed" },
            select: { id: true },
            take: 1,
          },
          operationsExceptions: {
            // prisma-not-ok: explicit non-null waivers reduce only their matching vehicle obligation.
            where: { OR: [{ status: { in: ["Open", "Acknowledged"] } }, { waivedAt: { not: null } }] },
            select: { id: true, category: true, severity: true, summary: true, status: true,
              waivedAt: true, vehicleId: true, vehicleVin: true, vehicleLabel: true },
          },
        },
      },
    },
  },
} satisfies Prisma.TripSelect;

type CloseoutRow = Prisma.TripGetPayload<{ select: typeof closeoutSelect }>;

function movementBlockers(row: CloseoutRow): TripCloseoutIssue[] {
  return row.movements.flatMap((movement) => movement.status === "Delivered" ? [] : [{
    code: "movement_incomplete" as const,
    message: "Every active vehicle movement must be delivered before office closeout.",
    loadId: movement.loadId,
    subjectId: movement.id,
  }]);
}

export function summarizeTripCloseout(
  row: CloseoutRow,
  actualMiles: number | null = row.actualMiles
): TripCloseoutSummary {
  const hardBlockers = movementBlockers(row);
  const warnings: TripCloseoutIssue[] = [];
  const missingDocumentLoadIds: string[] = [];
  let codRequiredCount = 0;
  let codReportedCount = 0;
  let codReportedCents = 0;

  for (const membership of row.tripLoads) {
    const { load } = membership;
    const external = parseExternalInspectionPolicy(load.cargoInspectionPolicy);
    if (external) {
      const latest = load.externalInspectionAttestations[0];
      const waived = waivedVehicles(load.assignedVehicles, load.operationsExceptions.filter((exception) => exception.waivedAt !== null));
      const identities = load.assignedVehicles.length ? load.assignedVehicles.filter((vehicle) => !waived.has(vehicle.id)).map((vehicle) => ({ id: vehicle.id, vin: vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin) }))
        : [{ id: load.id, vin: normalizeVin(load.vin) }];
      const reportedIdentities = externalInspectionVehicleIdentitySchema.array().safeParse(latest?.vehicleIdentities);
      const matches = latest && latest.driverId === load.driverId && latest.providerId === external.providerId && latest.policyVersion === external.version &&
        reportedIdentities.success && sameVehicleIdentities(reportedIdentities.data, identities);
      if (!matches || latest.response !== "submitted") {
        warnings.push({ code: "missing_delivery_evidence", loadId: membership.loadId, loadNumber: load.loadNumber,
          message: matches && latest.response === "could_not" ? `The driver could not submit the broker inspections: ${latest.reason ?? "ask the driver for details"}.`
            : "The driver's confirmation of broker inspection submission is still pending." });
      }
      const documents = invoiceDocumentFactsWithExternalEvidence({ ...load, inspections: [] });
      if (!documents.hasConsigneeDeliverySignature && !documents.hasFullySignedBol) {
        missingDocumentLoadIds.push(membership.loadId);
        warnings.push({ code: "missing_delivery_evidence", loadId: membership.loadId, loadNumber: load.loadNumber,
          message: "The broker's actual BOL or proof of delivery still needs office review. A driver confirmation is not a document." });
      }
    } else if (load.inspections.length === 0) {
      missingDocumentLoadIds.push(membership.loadId);
      warnings.push({
        code: "missing_delivery_evidence",
        message: "No completed delivery inspection is attached to this load.",
        loadId: membership.loadId,
        loadNumber: load.loadNumber,
      });
    }
    if (isDriverCollectionMethod(load.paymentMethod)) {
      codRequiredCount += 1;
      // A CodCollection survives a Load being removed from one Trip and added
      // to another (@@unique([orgId, loadId])). Counting it unscoped both
      // credited this Trip with cash it never collected AND suppressed the
      // missing-report warning for the Load that still owes one.
      const report = load.codCollection;
      if (report && report.tripId === row.id && collectionReportMatchesStage(load.paymentMethod, report, collectionStageForMethod(load.paymentMethod)!)) {
        codReportedCount += 1;
        codReportedCents += report.amountCents;
      } else if (report) {
        warnings.push({
          code: "cod_report_outside_trip",
          message:
            "This collection report belongs to a different collection stage, another Trip or Direct work. Its cash is excluded from this closeout, and this Trip has no report for the load.",
          loadId: membership.loadId,
          loadNumber: load.loadNumber,
        });
      } else {
        warnings.push({
          code: "missing_cod_report",
          message: "This load has no driver collection report.",
          loadId: membership.loadId,
          loadNumber: load.loadNumber,
        });
      }
    }
    for (const exception of load.operationsExceptions) {
      if (exception.status !== "Open" && exception.status !== "Acknowledged") continue;
      const safetyCritical =
        exception.severity === "Critical" || exception.category.trim().toLowerCase() === "safety";
      (safetyCritical ? hardBlockers : warnings).push({
        code: safetyCritical ? "safety_exception" : "open_exception",
        message: exception.summary,
        loadId: membership.loadId,
        loadNumber: load.loadNumber,
        subjectId: exception.id,
      });
    }
  }
  for (const inspection of row.ptiInspections) {
    for (const defect of inspection.defects) {
      hardBlockers.push({
        code: "out_of_service_pti",
        message: "An open out-of-service PTI defect must be resolved before closeout.",
        subjectId: defect.id,
      });
    }
  }
  if (actualMiles === null) {
    warnings.push({
      code: "missing_actual_miles",
      message: "Actual Trip mileage has not been recorded.",
    });
  }
  return {
    hardBlockers,
    warnings,
    actualMiles,
    cod: {
      requiredCount: codRequiredCount,
      reportedCount: codReportedCount,
      reportedCents: codReportedCount > 0 ? codReportedCents : null,
    },
    missingDocumentLoadIds,
  };
}

export async function readTripCloseout(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  actualMiles?: number | null
): Promise<TripCloseoutSummary | null> {
  const row = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: closeoutSelect,
  });
  if (!row) return null;
  const summary = summarizeTripCloseout(row, actualMiles === undefined ? row.actualMiles : actualMiles);
  const required = await getRequiredPtiTripTasks(tx, orgId, tripId);
  summary.hardBlockers.push(...required.map(task => ({
    code: "required_pti" as const,
    subjectId: task.occurrenceKey,
    message: `${task.label}: complete the required rig inspection or record an authorized PTI exception.`,
  })));
  return summary;
}
