import { describe, expect, it } from "vitest";
import {
  isEditAdjacent,
  scoreCandidate,
  validateSuggestion,
} from "./llm-adjudicate-policy";

const evidence = {
  evidenceId: "e",
  payerLabel: "ACV",
  customerId: "cust_acv",
  claimedRef: "15751635-T",
  normalizedRef: "15751635",
  amountCents: 100_000,
  cardId: "c",
  cardPayload: "{}",
};
const candidate = {
  loadNumber: "15751635",
  normalizedLoadNumber: "15751635",
  grossRateCents: 100_000,
  customerId: "cust_acv",
  customerName: "ACV",
  vin: null,
  invoiceStatus: "Sent",
  paidDate: null,
  quickPayFeePercent: null,
};

describe("isEditAdjacent", () => {
  it("accepts equality and one substitution, insert, or delete", () => {
    expect(isEditAdjacent("15751635", "15751635")).toBe(true);
    expect(isEditAdjacent("15751635", "15751636")).toBe(true);
    expect(isEditAdjacent("15751635", "157516350")).toBe(true);
    expect(isEditAdjacent("157516350", "15751635")).toBe(true);
  });

  it("rejects two or more edits", () => {
    expect(isEditAdjacent("15751635", "15751600")).toBe(false);
    expect(isEditAdjacent("abc", "xyz")).toBe(false);
  });
});

describe("scoreCandidate", () => {
  it("keeps a ref, amount, and payer match", () => {
    expect(scoreCandidate(evidence, candidate, "cust_acv")).toBeGreaterThan(0);
  });

  it("excludes a wholly unrelated load", () => {
    expect(
      scoreCandidate(
        evidence,
        {
          ...candidate,
          loadNumber: "99999999",
          normalizedLoadNumber: "99999999",
          grossRateCents: 5,
          customerId: "cust_other",
        },
        "cust_acv"
      )
    ).toBeNull();
  });
});

describe("validateSuggestion", () => {
  const candidates = [candidate];

  it("accepts an in-candidate suggestion with both deterministic checks", () => {
    const result = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "high",
        reasoning: "bill suffix -T",
        transformNoticed: "trailing -T",
      },
      evidence,
      candidates,
      "cust_acv"
    );
    expect(result).toMatchObject({
      loadNumber: "15751635",
      validated: { amountOk: true, payerOk: true },
    });
  });

  it("drops a hallucinated non-candidate", () => {
    expect(
      validateSuggestion(
        {
          suggestedLoadNumber: "00000000",
          confidence: "high",
          reasoning: "x",
          transformNoticed: null,
        },
        evidence,
        candidates,
        "cust_acv"
      )
    ).toBeNull();
  });

  it("accepts a model decline as no suggestion", () => {
    expect(
      validateSuggestion(
        {
          suggestedLoadNumber: null,
          confidence: "low",
          reasoning: "none fit",
          transformNoticed: null,
        },
        evidence,
        candidates,
        "cust_acv"
      )
    ).toBeNull();
  });

  it("labels a failed amount check instead of hiding it", () => {
    const short = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "medium",
        reasoning: "ref matches, amount short",
        transformNoticed: null,
      },
      { ...evidence, amountCents: 10_000 },
      candidates,
      "cust_acv"
    );
    expect(short?.validated.amountOk).toBe(false);
  });

  it("labels an unresolved payer instead of hiding it", () => {
    const unresolved = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "low",
        reasoning: "ref only",
        transformNoticed: null,
      },
      evidence,
      candidates,
      null
    );
    expect(unresolved?.validated.payerOk).toBe(false);
  });

  it("caps amount-only confidence at medium", () => {
    const amountOnly = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "high",
        reasoning: "amount matches exactly",
        transformNoticed: null,
      },
      evidence,
      candidates,
      null
    );
    expect(amountOnly?.confidence).toBe("medium");
  });

  it("caps confidence at low when neither deterministic signal holds", () => {
    const neither = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "high",
        reasoning: "gut feeling",
        transformNoticed: null,
      },
      { ...evidence, amountCents: 10_000 },
      candidates,
      null
    );
    expect(neither?.confidence).toBe("low");
  });

  it("keeps high confidence when both deterministic signals hold", () => {
    const both = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "high",
        reasoning: "all signals agree",
        transformNoticed: null,
      },
      evidence,
      candidates,
      "cust_acv"
    );
    expect(both?.confidence).toBe("high");
  });

  it("never upgrades low confidence", () => {
    const low = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "low",
        reasoning: "hesitant",
        transformNoticed: null,
      },
      evidence,
      candidates,
      "cust_acv"
    );
    expect(low?.confidence).toBe("low");
  });

  it("rejects visually blank reasoning", () => {
    expect(
      validateSuggestion(
        {
          suggestedLoadNumber: "15751635",
          confidence: "high",
          reasoning: "​​﻿⁠",
          transformNoticed: null,
        },
        evidence,
        candidates,
        "cust_acv"
      )
    ).toBeNull();
  });

  it("collapses an unknown confidence value to low", () => {
    const result = validateSuggestion(
      {
        suggestedLoadNumber: "15751635",
        confidence: "SUPER-SURE",
        reasoning: "x",
        transformNoticed: null,
      },
      evidence,
      candidates,
      "cust_acv"
    );
    expect(result?.confidence).toBe("low");
  });
});
