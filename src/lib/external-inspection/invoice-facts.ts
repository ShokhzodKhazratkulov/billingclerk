/** Storage-independent projection; preserves invoice-gate's zero-import boundary. */
import { invoiceDocumentFacts, type InvoiceDocumentEvidence } from "@/lib/invoice-gate";
import { reviewedExternalInvoiceCodes } from "./evidence";
import { normalizeVin } from "@/lib/p6/vehicle-contract";

export function invoiceDocumentFactsWithExternalEvidence(evidence: InvoiceDocumentEvidence) {
  return invoiceDocumentFacts({ ...evidence,
    reviewedExternalDocumentCodes: reviewedExternalInvoiceCodes({
      loadId: evidence.id, policy: evidence.cargoInspectionPolicy,
      vehicleIds: evidence.assignedVehicles?.map(({ id }) => id), documents: evidence.documents ?? [],
      vehicleIdentities: evidence.assignedVehicles?.length
        ? evidence.assignedVehicles.map((vehicle) => ({ id: vehicle.id, vin: vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin) }))
        : evidence.id ? [{ id: evidence.id, vin: normalizeVin(evidence.vin) }] : undefined,
    }),
  });
}
