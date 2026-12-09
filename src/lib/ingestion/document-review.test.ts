import { describe, expect, it } from "vitest";
import { applyDocumentSourceEvidence, carrierRateValues, hasReviewedVehicleIdentity, parsedPaymentInstructions, sourceReviewRequired } from "./document-review";
import { normalizeParsedDocumentForReview, parsedDocumentQuality } from "./parsed-document-normalization";

describe("source conflicts survive agreeing model reads", () => {
  const candidate = { grossRate: 950, loadNumber: "QA-CONFLICT", vehicles: [{ vin: "1HGCM82633A004404" }] };
  it("does not select $950 when both models miss a printed $800 carrier total", () => {
    const review = normalizeParsedDocumentForReview(applyDocumentSourceEvidence(candidate, [candidate, candidate], "TOTAL CARRIER RATE $800.00\nTOTAL CARRIER RATE $950.00"));
    expect(carrierRateValues(review).sort()).toEqual([80000, 95000]);
    expect(review.grossRate).toBeNull();
    expect(sourceReviewRequired(review)).toBe(true);
    expect(parsedDocumentQuality(review)?.issueCodes).toContain("CONFLICTING_CARRIER_RATES");
  });
  it("does not confuse repeated totals, driver pay or unit prices with a rate conflict", () => {
    const review = applyDocumentSourceEvidence(candidate, [candidate, candidate], "TOTAL CARRIER RATE $950.00\nDriver Pay $700.00\nPer vehicle $475.00\nTOTAL CARRIER RATE $950.00");
    expect(carrierRateValues(review)).toEqual([95000]);
    expect(sourceReviewRequired(review)).toBe(false);
  });
  it("keeps conflicts observed in images by either independent read", () => {
    const review = applyDocumentSourceEvidence(candidate, [candidate, { ...candidate, carrierRateCandidates: [{ amount: 800 }, { amount: 950 }] }]);
    expect(carrierRateValues(review)).toHaveLength(2);
    expect(review.grossRate).toBeNull();
  });
  it("retains invalid rate evidence and requires review instead of dropping it", () => {
    const review = normalizeParsedDocumentForReview(applyDocumentSourceEvidence(candidate, [candidate, { carrierRateCandidates: [{ amount: "unreadable" }] }]));
    expect(review.grossRate).toBeNull();
    expect(sourceReviewRequired(review)).toBe(true);
    expect(parsedDocumentQuality(review)?.issueCodes).toContain("INVALID_MONEY");
  });
  it("flags a missing manifest and rejects its placeholder as vehicle identity", () => {
    const vehicle = { vehicleInfo: "See missing page 2", vehicleColor: "Black" };
    const review = normalizeParsedDocumentForReview(applyDocumentSourceEvidence({ vehicles: [vehicle] }, [{ vehicles: [vehicle] }], "manifest on missing page 2"));
    expect(sourceReviewRequired(review)).toBe(true);
    expect(parsedDocumentQuality(review)?.issueCodes).toContain("MISSING_VEHICLE_MANIFEST");
    expect(hasReviewedVehicleIdentity(vehicle)).toBe(false);
    expect(hasReviewedVehicleIdentity({ vehicleInfo: "2023 Toyota Camry" })).toBe(true);
  });
  it("maps explicit BILL independently of Net terms and leaves absent methods for manual choice", () => {
    expect(parsedPaymentInstructions({ paymentTerms: "BILL (invoice/AR) - Net 30" })).toEqual({ paymentMethod: "BILL", paymentTerms: "Net 30" });
    expect(parsedPaymentInstructions({ paymentMethod: "BILL", paymentTerms: "Net 30" })).toEqual({ paymentMethod: "BILL", paymentTerms: "Net 30" });
    expect(parsedPaymentInstructions({ paymentTerms: "Net 30" }).paymentMethod).toBe("");
    expect(parsedPaymentInstructions({ paymentTerms: "BILL (Net 15)" })).toEqual({ paymentMethod: "BILL", paymentTerms: "Net 15" });
  });
});
