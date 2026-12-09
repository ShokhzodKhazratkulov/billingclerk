import { describe, expect, it } from "vitest";
import { reviewedExternalInvoiceCodes, externalDocumentReviewInputSchema } from "./evidence";
import { invoiceDocumentFactsWithExternalEvidence as invoiceDocumentFacts } from "./invoice-facts";

const policy = { mode: "external", version: 1, providerId: "carpool", requiredPhases: ["Pickup", "Delivery"],
  source: "load", externalReference: "123", resolvedAt: "2026-09-11T12:00:00Z" };
const review = { version: 1, policyVersion: 1, providerId: "carpool", loadId: "l1", documentId: "d1", vehicleIds: ["v1", "v2"],
  vehicleIdentities: [{ id: "v1", vin: null }, { id: "v2", vin: null }],
  phases: ["Pickup", "Delivery"], codes: ["signed-bol", "pod", "inspection-complete"],
  reviewedAt: "2026-09-11T13:00:00Z", reviewedById: "owner1" };
const input = { loadId: "l1", policy, vehicleIds: ["v1", "v2"],
  vehicleIdentities: review.vehicleIdentities,
  documents: [{ id: "d1", kind: "evidence", externalInspectionEvidence: review }] };
describe("external document eligibility", () => {
  it("accepts an actual file reviewed for the exact provider, load, manifest and phases", () => {
    expect(reviewedExternalInvoiceCodes(input)).toEqual(["signed-bol", "pod", "inspection-complete"]);
  });
  it("does not accept a driver's Yes or an unreviewed file", () => {
    expect(reviewedExternalInvoiceCodes({ ...input, documents: [{ id: "d1", kind: "evidence", externalInspectionEvidence: { response: "submitted" } }] })).toEqual([]);
  });
  it("rejects evidence moved to another load or a changed manifest", () => {
    expect(reviewedExternalInvoiceCodes({ ...input, loadId: "l2" })).toEqual([]);
    expect(reviewedExternalInvoiceCodes({ ...input, vehicleIds: ["v1", "v2", "v3"] })).toEqual([]);
    expect(reviewedExternalInvoiceCodes({ ...input, vehicleIdentities: [{ id: "v1", vin: "1HGCM82633A004352" }, { id: "v2", vin: null }] })).toEqual([]);
    expect(reviewedExternalInvoiceCodes({ ...input, documents: [{ ...input.documents[0], id: "d2" }] })).toEqual([]);
  });
  it("does not grant a pickup+delivery document from delivery-only evidence", () => {
    expect(reviewedExternalInvoiceCodes({ ...input, documents: [{ ...input.documents[0], externalInspectionEvidence: { ...review, phases: ["Delivery"] } }] })).toEqual(["pod"]);
    expect(externalDocumentReviewInputSchema.safeParse({ loadId: "l1", documentId: "d1", providerId: "carpool", vehicleIds: ["v1"], phases: ["Delivery"], codes: ["signed-bol"], reason: "Reviewed" }).success).toBe(false);
  });
  it("actually reaches the invoice document gate without native inspection fabrication", () => {
    expect(invoiceDocumentFacts({ id: "l1", cargoInspectionPolicy: policy,
      assignedVehicles: [{ id: "v1" }, { id: "v2" }], documents: input.documents,
    })).toEqual({ hasRateConfirmation: false, hasFullySignedBol: true, hasConsigneeDeliverySignature: true, inspectionCompleted: true });
  });
});
