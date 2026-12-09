import { describe, it, expect } from "vitest";
import { applyDeliveredPatch } from "./load-status";
import { calculateDueDate } from "./date-utils";

/**
 * applyDeliveredPatch parity + unit tests. This helper was EXTRACTED from the web
 * PUT /api/loads Delivered block; these pin the exact behavior that block had so
 * the web edit and the TMA "Mark delivered" can never drift:
 *   - dueDate derived from paymentTerms via calculateDueDate (the ONE authority)
 *   - deliveryDate stamped ONCE (only on the Pending/InTransit → Delivered flip,
 *     never re-stamped, suppressed when the caller provides an explicit date)
 *   - no-op when the load is already Delivered / not becoming Delivered
 */
const NOW = new Date("2026-01-05T00:00:00Z"); // a Monday

describe("applyDeliveredPatch — deliveryDate stamp-once", () => {
  it("stamps deliveryDate=now when a non-delivered load becomes Delivered", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: null, deliveryDate: null },
      null,
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.stampDeliveryDate).toBe(true);
  });

  it("does NOT re-stamp when the load already has a deliveryDate", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: null, deliveryDate: new Date("2025-12-01T00:00:00Z") },
      null,
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.stampDeliveryDate).toBe(false);
  });

  it("does NOT stamp when the caller supplies an explicit deliveryDate (that real date wins)", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: null, deliveryDate: null },
      null,
      {
        nextStatus: "Delivered",
        explicitDeliveryDate: new Date("2026-01-04T00:00:00Z"),
        hasIncomingDueDate: false,
      },
      NOW
    );
    expect(patch.stampDeliveryDate).toBe(false);
  });

  it("does NOT stamp when the load is already Delivered (re-save no-op)", () => {
    const patch = applyDeliveredPatch(
      { status: "Delivered", paymentTerms: "Net 30", deliveryDate: new Date("2025-12-01T00:00:00Z") },
      { dueDate: new Date("2025-12-31T00:00:00Z") },
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.stampDeliveryDate).toBe(false);
  });
});

describe("applyDeliveredPatch — dueDate from paymentTerms", () => {
  it("derives autoDueDate from the load's payment terms on the Delivered flip", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: "Net 30", deliveryDate: null },
      null,
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toEqual(calculateDueDate(NOW, "Net 30"));
  });

  it("uses the incoming payment-terms change over the stored terms", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: "Net 15", deliveryDate: null },
      null,
      {
        nextStatus: "Delivered",
        nextPaymentTerms: "Net 45",
        explicitDeliveryDate: null,
        hasIncomingDueDate: false,
      },
      NOW
    );
    expect(patch.autoDueDate).toEqual(calculateDueDate(NOW, "Net 45"));
  });

  it("does NOT derive a due date when there are no payment terms at all", () => {
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: null, deliveryDate: null },
      null,
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toBeUndefined();
  });

  it("STILL derives autoDueDate on the Delivered flip even with an incoming dueDate (parity with the web PUT)", () => {
    // PARITY NOTE: the pre-extraction web PUT computed autoDueDate on
    // isBecomingDelivered regardless of incomingDueDate, then wrote
    // resolveDueDatePatch(incomingDueDate, autoDueDate) — where autoDueDate WINS
    // when present (autoCalculated is returned first). So the auto date derived
    // from the flip is the one persisted. hasIncomingDueDate suppresses ONLY the
    // terms-added-to-Delivered path (isUpdatingTermsOnDelivered), never the
    // becoming-Delivered path — which is exactly what this asserts.
    const patch = applyDeliveredPatch(
      { status: "InTransit", paymentTerms: "Net 30", deliveryDate: null },
      null,
      { nextStatus: "Delivered", explicitDeliveryDate: null, hasIncomingDueDate: true },
      NOW
    );
    expect(patch.autoDueDate).toEqual(calculateDueDate(NOW, "Net 30"));
  });

  it("derives a due date when terms are ADDED to an already-Delivered load with no due date", () => {
    const patch = applyDeliveredPatch(
      { status: "Delivered", paymentTerms: null, deliveryDate: new Date("2025-12-01T00:00:00Z") },
      { dueDate: null },
      { nextPaymentTerms: "Net 30", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toEqual(calculateDueDate(NOW, "Net 30"));
    // No re-stamp of deliveryDate on an already-delivered load.
    expect(patch.stampDeliveryDate).toBe(false);
  });

  it("does NOT derive when terms are added but the delivered load ALREADY has a due date", () => {
    const patch = applyDeliveredPatch(
      { status: "Delivered", paymentTerms: null, deliveryDate: new Date("2025-12-01T00:00:00Z") },
      { dueDate: new Date("2025-12-31T00:00:00Z") },
      { nextPaymentTerms: "Net 30", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toBeUndefined();
  });
});

describe("applyDeliveredPatch — no-op cases", () => {
  it("is a full no-op when the status isn't changing to Delivered", () => {
    const patch = applyDeliveredPatch(
      { status: "Pending", paymentTerms: "Net 30", deliveryDate: null },
      null,
      { nextStatus: "InTransit", explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toBeUndefined();
    expect(patch.stampDeliveryDate).toBe(false);
  });

  it("is a no-op when no status/terms change is present at all", () => {
    const patch = applyDeliveredPatch(
      { status: "Pending", paymentTerms: "Net 30", deliveryDate: null },
      null,
      { explicitDeliveryDate: null, hasIncomingDueDate: false },
      NOW
    );
    expect(patch.autoDueDate).toBeUndefined();
    expect(patch.stampDeliveryDate).toBe(false);
  });
});
