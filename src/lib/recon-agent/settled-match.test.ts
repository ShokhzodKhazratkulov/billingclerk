import { describe, expect, it } from "vitest";
import { matchEvidence, type EvidenceForMatch, type LoadCandidate } from "./match";

const evidence: EvidenceForMatch = {
  evidenceId: "qa-evidence", payerLabel: "QA Broker", customerId: "qa-broker",
  claimedRef: "311272", normalizedRef: "311272", amountCents: 120_000,
};
const invoice: LoadCandidate = {
  financialsId: "qa-fin", loadNumber: "311272", vin: null,
  customerId: "qa-broker", customerName: "QA Broker", grossRateCents: 120_000,
  invoiceStatus: "Paid", paidDate: "2026-09-10T00:00:00.000Z",
  paidAmountCents: 120_000, writeOffCents: 0, quickPayFeePercent: null,
};

describe("positive invoice settlement is distinct from evidence verification", () => {
  it.each([false, true])("retires already paid work with amountUnverified=%s", (amountUnverified) => {
    expect(matchEvidence({ ...evidence, amountUnverified }, [invoice])).toMatchObject({
      outcome: "already-paid", invoiceSettled: true,
    });
  });

  it.each<Partial<LoadCandidate>>([
    { invoiceStatus: "Sent" }, { paidDate: null },
    { paidAmountCents: null }, { writeOffCents: null },
    { paidAmountCents: undefined, writeOffCents: undefined },
    { paidAmountCents: 60_000 }, { paidAmountCents: 130_000 },
    { paidAmountCents: 0, writeOffCents: 120_000 },
    { grossRateCents: 130_000 }, { customerId: "different-broker" },
  ])("does not retire when invoice settlement or payer is unproven: %j", (change) => {
    const result = matchEvidence({ ...evidence, amountUnverified: true }, [{ ...invoice, ...change }]);
    expect(result.invoiceSettled).toBeUndefined();
    expect(result.outcome).not.toBe("exact");
  });

  it.each<Partial<EvidenceForMatch>>([
    { amountCents: null }, { amountCents: 60_000 }, { amountCents: 130_000 },
    { customerId: null }, { injectionSuspicious: true },
    { emailAuthDowngrade: true }, { dateImplausible: true },
  ])("retains unresolved or unsafe evidence for review: %j", (change) => {
    expect(matchEvidence({ ...evidence, ...change }, [invoice]).invoiceSettled).toBeUndefined();
  });

  it("does not choose a paid invoice when the reference has multiple candidates", () => {
    const result = matchEvidence(evidence, [invoice, { ...invoice, financialsId: "qa-fin-2" }]);
    expect(result).toMatchObject({ outcome: "ambiguous", matchedFinancialsId: null });
    expect(result.invoiceSettled).toBeUndefined();
  });
});
