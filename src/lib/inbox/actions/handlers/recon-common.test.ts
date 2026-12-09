import { describe, expect, it } from "vitest";
import {
  reconEvidenceBookingIneligibility,
  type ReconEvidenceRow,
} from "./recon-common";

function evidence(overrides: Partial<ReconEvidenceRow> = {}): ReconEvidenceRow {
  return {
    id: "ev-1",
    status: "matched",
    payerLabel: "Payer",
    claimedRef: "LOAD-1",
    normalizedRef: "LOAD-1",
    amountCents: 10_000,
    evidenceDate: null,
    matchedFinancialsId: "fin-1",
    method: "email",
    sourceDocumentId: "doc-1",
    sourceBrokerReplyId: null,
    rawExtract: null,
    ...overrides,
  };
}

describe("reconEvidenceBookingIneligibility", () => {
  it("allows active evidence backed by an archived document", () => {
    expect(reconEvidenceBookingIneligibility(evidence())).toBeNull();
  });

  it("allows a reply claim backed by its durable BrokerReply", () => {
    expect(
      reconEvidenceBookingIneligibility(
        evidence({
          method: "reply-claim",
          sourceDocumentId: null,
          sourceBrokerReplyId: "reply-1",
        })
      )
    ).toBeNull();
  });

  it.each(["manual-paste", "email", "email-attachment", "reply-claim"])(
    "refuses source-less %s evidence regardless of its active status",
    (method) => {
      expect(
        reconEvidenceBookingIneligibility(
          evidence({
            method,
            status: "matched",
            sourceDocumentId: null,
            sourceBrokerReplyId: null,
          })
        )
      ).toMatch(/no verifiable source/);
    }
  );

  it("refuses the source-unavailable terminal state", () => {
    expect(
      reconEvidenceBookingIneligibility(evidence({ status: "source_unavailable" }))
    ).toMatch(/original source is unavailable/);
  });

  it("fails closed for every other terminal or unknown status", () => {
    expect(reconEvidenceBookingIneligibility(evidence({ status: "consumed" }))).toMatch(
      /already booked/
    );
    expect(reconEvidenceBookingIneligibility(evidence({ status: "future_terminal" }))).toMatch(
      /terminal status/
    );
  });
});
