import { describe, it, expect } from "vitest";
import { matchEvidence, type EvidenceForMatch, type LoadCandidate } from "./match";
import { normalizeRef } from "./normalize";

/** A resolved-payer evidence row for load "575115856" (Manheim "10"-padded), $1,000. */
function evidence(over: Partial<EvidenceForMatch> = {}): EvidenceForMatch {
  const claimedRef = over.claimedRef ?? "10575115856";
  return {
    evidenceId: "ev1",
    payerLabel: "Manheim",
    customerId: "cust_manheim",
    claimedRef,
    normalizedRef: over.normalizedRef ?? normalizeRef(claimedRef),
    amountCents: 100_000,
    ...over,
  };
}

/** A candidate load "575115856", broker cust_manheim, gross $1,000, not paid. */
function candidate(over: Partial<LoadCandidate> = {}): LoadCandidate {
  return {
    financialsId: "fin1",
    loadNumber: "575115856",
    vin: null,
    customerId: "cust_manheim",
    customerName: "Manheim",
    grossRateCents: 100_000,
    invoiceStatus: "Sent",
    paidDate: null,
    quickPayFeePercent: null,
    ...over,
  };
}

describe("matchEvidence — the 3-signal core (L2)", () => {
  it("EXACT: ref + payer + amount all agree (10-prefix ref joins the unpadded load)", () => {
    const r = matchEvidence(evidence(), [candidate()]);
    expect(r.outcome).toBe("exact");
    expect(r.matchedFinancialsId).toBe("fin1");
    expect(r.matchedLoadNumber).toBe("575115856");
  });

  it("UNMATCHED: no load matches the ref (signal 1 fails)", () => {
    const r = matchEvidence(evidence({ claimedRef: "999999999" }), [candidate()]);
    expect(r.outcome).toBe("unmatched");
    expect(r.matchedFinancialsId).toBeNull();
  });

  it("AMBIGUOUS: ref matches >1 load — the id-reuse / split-row trap (never auto-pick)", () => {
    const two = [candidate({ financialsId: "finA" }), candidate({ financialsId: "finB", loadNumber: "10575115856" })];
    const r = matchEvidence(evidence(), two);
    expect(r.outcome).toBe("ambiguous");
    expect(r.matchedFinancialsId).toBeNull();
  });

  it("AMBIGUOUS: id reused across brokers — signal 2 (payer) kills the ref hit", () => {
    // Same ref, but the load belongs to a DIFFERENT broker than the payer resolved to.
    const r = matchEvidence(evidence({ customerId: "cust_manheim" }), [
      candidate({ customerId: "cust_syngin", customerName: "Syngin" }),
    ]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/different broker/i);
  });

  it("AMBIGUOUS: payer unresolved (customerId null) — can't confirm the broker", () => {
    const r = matchEvidence(evidence({ customerId: null }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/did not resolve/i);
  });

  it("NULL amount can NEVER be 'exact' — two signals max → ambiguous (C-5 discipline)", () => {
    const r = matchEvidence(evidence({ amountCents: null }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/named no amount/i);
    // And it is NOT coerced to 0 anywhere.
    expect(r.evidenceAmountCents).toBeNull();
  });

  it("AMOUNT-MISMATCH: ref + payer hit but amount is a genuine short-pay", () => {
    const r = matchEvidence(evidence({ amountCents: 50_000 }), [candidate()]);
    expect(r.outcome).toBe("amount-mismatch");
    expect(r.reason).toMatch(/short-pay/i);
  });

  it("AMOUNT-MISMATCH: an overpay is flagged distinctly (not exact)", () => {
    const r = matchEvidence(evidence({ amountCents: 150_000 }), [candidate()]);
    expect(r.outcome).toBe("amount-mismatch");
    expect(r.reason).toMatch(/over-pay/i);
  });

  it("fee tolerance: a within-fee QuickPay short payment is EXACT, not a mismatch", () => {
    // $940 on a $1,000 gross at 6% → within tolerance → exact.
    const r = matchEvidence(evidence({ amountCents: 94_000 }), [candidate({ quickPayFeePercent: 6 })]);
    expect(r.outcome).toBe("exact");
  });

  it("fee tolerance boundary: one cent below the fee floor is amount-mismatch", () => {
    const r = matchEvidence(evidence({ amountCents: 93_999 }), [candidate({ quickPayFeePercent: 6 })]);
    expect(r.outcome).toBe("amount-mismatch");
  });

  it("ALREADY-PAID: all three signals agree but the invoice is already Paid", () => {
    const r = matchEvidence(evidence(), [candidate({ invoiceStatus: "Paid", paidDate: "2026-08-22T00:00:00.000Z" })]);
    expect(r.outcome).toBe("already-paid");
    expect(r.matchedFinancialsId).toBe("fin1");
  });

  it("RPM dashed ref matches the dashed load number intact", () => {
    const ev = evidence({ claimedRef: "31528-71487", payerLabel: "RPM", customerId: "cust_rpm" });
    const load = candidate({ loadNumber: "31528-71487", customerId: "cust_rpm", customerName: "RPM" });
    expect(matchEvidence(ev, [load]).outcome).toBe("exact");
  });

  it("fingerprint changes when the load's status flips (drives card expiry)", () => {
    const fpUnpaid = matchEvidence(evidence(), [candidate()]).fingerprint;
    const fpPaid = matchEvidence(evidence(), [candidate({ invoiceStatus: "Paid" })]).fingerprint;
    expect(fpUnpaid).not.toBe(fpPaid);
  });

  it("split-row: two evidence rows same ref summing to gross do NOT auto-match — each is judged alone", () => {
    // Roadmap L11: the SUM is a human decision. Row A ($700) alone vs the $1000 load
    // is an amount-mismatch, NOT a partial auto-book.
    const a = matchEvidence(evidence({ evidenceId: "evA", amountCents: 70_000 }), [candidate()]);
    const b = matchEvidence(evidence({ evidenceId: "evB", amountCents: 30_000 }), [candidate()]);
    expect(a.outcome).toBe("amount-mismatch");
    expect(b.outcome).toBe("amount-mismatch");
  });

  // ── PR-3 value-level guard: the DEMOTION (C-2 — enforced server-side, not drawn) ──────
  it("UNVERIFIED amount + a PERFECT ref+payer+amount coincidence → ambiguous, NOT exact", () => {
    // Every signal would otherwise agree ($1,000 == $1,000 gross, ref + payer match) — the
    // exact case that books money. But the amount could not be grounded in the source text
    // (a numeric hallucination), so the guard caps it at ambiguous: no mark-paid can fire.
    const r = matchEvidence(evidence({ amountUnverified: true }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/could not be verified against the source text/i);
    // The load is still surfaced for the human (matched, not null) and the amount echoed.
    expect(r.matchedFinancialsId).toBe("fin1");
    expect(r.evidenceAmountCents).toBe(100_000);
  });

  it("LEGACY row (amountUnverified undefined) is treated as VERIFIED → unchanged 'exact'", () => {
    // The flag only demotes when explicitly === true; an absent flag never breaks the queue.
    const r = matchEvidence(evidence(), [candidate()]);
    expect(r.outcome).toBe("exact");
    expect(evidence().amountUnverified).toBeUndefined();
  });

  it("amountUnverified===false is also treated as verified (explicit-true-only demotion)", () => {
    const r = matchEvidence(evidence({ amountUnverified: false }), [candidate()]);
    expect(r.outcome).toBe("exact");
  });

  it("the demotion runs BEFORE the amount signal — an unverified within-tolerance short-pay is still ambiguous", () => {
    // $940 on $1,000 at 6% would be an EXACT within-fee QuickPay match; unverified caps it.
    const r = matchEvidence(
      evidence({ amountCents: 94_000, amountUnverified: true }),
      [candidate({ quickPayFeePercent: 6 })]
    );
    expect(r.outcome).toBe("ambiguous");
  });

  it("an UNVERIFIED row with a failed payer signal keeps the payer-mismatch verdict (guard doesn't mask signal 2)", () => {
    // The value guard runs only AFTER ref+payer agree; a payer mismatch still short-circuits
    // to its own ambiguous reason (the guard never hides a more fundamental failure).
    const r = matchEvidence(evidence({ customerId: null, amountUnverified: true }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/did not resolve/i);
  });

  it("an implausible evidence date caps a perfect match for human review", () => {
    const r = matchEvidence(evidence({ dateImplausible: true }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/date is implausible/i);
    expect(r.matchedFinancialsId).toBe("fin1");
  });
});

describe("matchEvidence — PR-7 provenance guards (injection + email-auth downgrade)", () => {
  it("INJECTION: a perfect ref+payer+amount match is CAPPED at ambiguous when injectionSuspicious", () => {
    // The exact case that books money — but the source email carried a prompt-injection attempt,
    // so the provenance guard caps it: no mark-paid can fire. The load is still surfaced.
    const r = matchEvidence(evidence({ injectionSuspicious: true }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/prompt-injection/i);
    expect(r.matchedFinancialsId).toBe("fin1");
    expect(r.evidenceAmountCents).toBe(100_000);
  });

  it("EMAIL-AUTH: a perfect match is CAPPED at ambiguous when emailAuthDowngrade (spoofed From)", () => {
    const r = matchEvidence(evidence({ emailAuthDowngrade: true }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/email authentication|spoof/i);
    expect(r.matchedFinancialsId).toBe("fin1");
  });

  it("INJECTION caps BEFORE the amount signal — an unverified-tolerance match is still ambiguous", () => {
    // $940 on $1,000 at 6% would be a within-fee EXACT; injection caps it regardless of amount.
    const r = matchEvidence(
      evidence({ amountCents: 94_000, injectionSuspicious: true }),
      [candidate({ quickPayFeePercent: 6 })]
    );
    expect(r.outcome).toBe("ambiguous");
  });

  it("INJECTION wins over the amount-unverified reason (injection is the stronger provenance signal)", () => {
    // Both flags set: the injection reason is surfaced (checked first).
    const r = matchEvidence(
      evidence({ injectionSuspicious: true, amountUnverified: true }),
      [candidate()]
    );
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/prompt-injection/i);
  });

  it("LEGACY / unstamped rows (both flags undefined) are unchanged → 'exact'", () => {
    const r = matchEvidence(evidence(), [candidate()]);
    expect(r.outcome).toBe("exact");
    expect(evidence().injectionSuspicious).toBeUndefined();
    expect(evidence().emailAuthDowngrade).toBeUndefined();
  });

  it("explicit-false provenance flags are treated as clean (explicit-true-only demotion)", () => {
    const r = matchEvidence(
      evidence({ injectionSuspicious: false, emailAuthDowngrade: false }),
      [candidate()]
    );
    expect(r.outcome).toBe("exact");
  });

  it("a provenance flag does NOT mask a more fundamental payer-mismatch failure", () => {
    // The provenance guards run only AFTER ref+payer agree; an unresolved payer short-circuits
    // to its own ambiguous reason first (parity with the amountUnverified guard).
    const r = matchEvidence(
      evidence({ customerId: null, injectionSuspicious: true }),
      [candidate()]
    );
    expect(r.outcome).toBe("ambiguous");
    expect(r.reason).toMatch(/did not resolve/i);
  });
});

describe("matchEvidence — VIN-aware matching (PR #223)", () => {
  const VIN = "KM8KNDDFXRU281788"; // the live Manheim-remittance VIN case (17 chars, no I/O/Q)

  it("EXACT: a VIN-shaped ref joins a load by exact VIN (loadNumber differs)", () => {
    const ev = evidence({ claimedRef: VIN, normalizedRef: normalizeRef(VIN) });
    const load = candidate({ loadNumber: "31579-66768", vin: VIN }); // unrelated load number
    const r = matchEvidence(ev, [load]);
    expect(r.outcome).toBe("exact");
    expect(r.matchedFinancialsId).toBe("fin1");
    expect(r.matchedLoadNumber).toBe("31579-66768"); // the matched load's number is shown
  });

  it("case-insensitive: a lowercased load VIN still matches the uppercased ref", () => {
    const ev = evidence({ claimedRef: VIN, normalizedRef: normalizeRef(VIN) });
    const load = candidate({ loadNumber: "L1", vin: VIN.toLowerCase() });
    expect(matchEvidence(ev, [load]).outcome).toBe("exact");
  });

  it("AMOUNT-MISMATCH via VIN: ref+payer agree on the VIN load but the amount is short", () => {
    const ev = evidence({ claimedRef: VIN, normalizedRef: normalizeRef(VIN), amountCents: 50_000 });
    const load = candidate({ loadNumber: "L2", vin: VIN });
    const r = matchEvidence(ev, [load]);
    expect(r.outcome).toBe("amount-mismatch");
    expect(r.signals.amount).toBe("short");
  });

  it("UNMATCHED: a VIN ref that no candidate load carries", () => {
    const ev = evidence({ claimedRef: VIN, normalizedRef: normalizeRef(VIN) });
    const load = candidate({ loadNumber: "L3", vin: "1FMSK7DH7MGA65707" }); // a DIFFERENT VIN
    const r = matchEvidence(ev, [load]);
    expect(r.outcome).toBe("unmatched");
    expect(r.matchedFinancialsId).toBeNull();
  });

  it("payer discipline unchanged: a VIN match to a different broker is ambiguous", () => {
    const ev = evidence({ claimedRef: VIN, normalizedRef: normalizeRef(VIN), customerId: "cust_manheim" });
    const load = candidate({ loadNumber: "L4", vin: VIN, customerId: "cust_other", customerName: "Other" });
    expect(matchEvidence(ev, [load]).outcome).toBe("ambiguous");
  });
});

/**
 * OWNER REQ 2b — the card MUST carry the order-id comparison + per-signal breakdown at
 * creation time. These assertions pin the MatchResult fields the payload/card render from
 * (claimedRef vs matchedLoadNumber, and the ref/payer/amount signal verdicts), for the
 * exact-match, amount-mismatch, and unmatched outcomes.
 */
describe("match-visibility fields (card payload — OWNER REQ 2b)", () => {
  it("EXACT carries claimedRef, payerLabel, matchedLoadNumber, and all-matched signals", () => {
    const r = matchEvidence(evidence(), [candidate()]);
    expect(r.outcome).toBe("exact");
    expect(r.claimedRef).toBe("10575115856");
    expect(r.payerLabel).toBe("Manheim");
    expect(r.matchedLoadNumber).toBe("575115856");
    expect(r.signals).toEqual({ ref: "matched", payer: "matched", amount: "exact" });
  });

  it("AMOUNT-MISMATCH shows ref+payer matched but the amount short/over", () => {
    const short = matchEvidence(evidence({ amountCents: 30_000 }), [candidate()]);
    expect(short.outcome).toBe("amount-mismatch");
    expect(short.signals).toEqual({ ref: "matched", payer: "matched", amount: "short" });
    expect(short.claimedRef).toBe("10575115856");
    expect(short.matchedLoadNumber).toBe("575115856");

    const over = matchEvidence(evidence({ amountCents: 200_000 }), [candidate()]);
    expect(over.signals.amount).toBe("over");
  });

  it("UNMATCHED shows the claimed ref, a null matched load, and ref:none", () => {
    const r = matchEvidence(evidence({ claimedRef: "999999999" }), [candidate()]);
    expect(r.outcome).toBe("unmatched");
    expect(r.claimedRef).toBe("999999999");
    expect(r.matchedLoadNumber).toBeNull();
    expect(r.signals).toEqual({ ref: "none", payer: "n/a", amount: "n/a" });
  });

  it("AMBIGUOUS (payer mismatch) records ref matched + payer mismatch", () => {
    const r = matchEvidence(evidence({ customerId: "cust_other" }), [candidate()]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.signals.ref).toBe("matched");
    expect(r.signals.payer).toBe("mismatch");
  });

  it("AMBIGUOUS (multi-candidate) records ref:multiple", () => {
    const r = matchEvidence(evidence(), [candidate(), candidate({ financialsId: "fin2" })]);
    expect(r.outcome).toBe("ambiguous");
    expect(r.signals.ref).toBe("multiple");
  });
});
