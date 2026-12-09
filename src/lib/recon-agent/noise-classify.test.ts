/**
 * precision-v2 CORPUS TRUTH TABLE — every live needs-review .eml (2026-07-11 corpus) mapped
 * to its EXPECTED card/drop verdict under the tightened card bar. Minimal fixtures (subject +
 * the few body lines the rules read) reconstructed from the real corpus; signatures/URLs
 * stripped. This is the regression net for "33 open cards, ~26 dispatch chatter".
 *
 * The verdict combines the pure poller gates without any I/O:
 *   - a >$0 TriumphPay digest CARDS (aggregate summary card, no evidence row);
 *   - else a COLLECTED tier (1/2) email CARDS on zero-yield iff cardOnZeroYield;
 *   - a purchase receipt / bank alert / ops-noise / $0 digest DROPS.
 */
import { describe, it, expect } from "vitest";
import { simpleParser } from "mailparser";
import { relevanceOf, buildAllowlist, wouldCardOnReview } from "./gmail-message-intake";
import {
  classifyNegativeDocument,
  isDeclineNoticeBlob,
  isNegativeDocumentBlob,
  type NegativeDocClass,
} from "./noise-classify";

function rfc822(from: string, subject: string, text = ""): Buffer {
  return Buffer.from(
    [`From: ${from}`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`, `Content-Type: text/plain; charset=utf-8`, ``, text].join(
      "\r\n"
    ),
    "utf-8"
  );
}

/** The full card decision the poller applies on a ZERO-YIELD email (no adapter extracted a
 *  line) — the realistic case for all these ops/chatter fixtures. */
async function cardsOnZeroYield(from: string, subject: string, text = ""): Promise<boolean> {
  const mail = await simpleParser(rfc822(from, subject, text));
  return wouldCardOnReview(mail, buildAllowlist());
}

interface Row {
  from: string;
  subject: string;
  text?: string;
  card: boolean;
  note: string;
}

// Every corpus email → expected card (true) / drop (false).
const CORPUS: Row[] = [
  // ACERTUS payment confirmations — CARD (subject-alone strong signal on a known payer).
  { from: "billing@acertusdelivers.com", subject: "17532633 - ACERTUS Peace of Mind Payment Confirmation", card: true, note: "acertus confirm 1" },
  { from: "billing@acertusdelivers.com", subject: "17581369 - ACERTUS Peace of Mind Payment Confirmation", card: true, note: "acertus confirm 2" },
  { from: "billing@acertusdelivers.com", subject: "17585493 - ACERTUS Peace of Mind Payment Confirmation", card: true, note: "acertus confirm 3" },
  // TriumphPay digests — >$0 CARD (aggregate), $0 DROP.
  { from: "donotreply@triumphpay.com", subject: "JKX LOGISTICS LLC - Invoice Status at a Glance", text: "*$376.00* paid over *1* invoices", card: true, note: "digest $376 >0" },
  { from: "donotreply@triumphpay.com", subject: "JKX LOGISTICS LLC - Invoice Status at a Glance", text: "*$0.00* paid over *0* invoices", card: false, note: "digest $0" },
  // Ritchie Bros purchase receipt — DROP (outbound money).
  { from: "noreply@ritchiebros.com", subject: "Payment confirmed - Your purchase is completed", text: "Your purchase is completed.", card: false, note: "ritchie purchase receipt" },
  // Cox dispatch chatter — DROP.
  { from: "Aryana.Robles@coxautoinc.com", subject: "CONFIRM ETA", card: false, note: "cox confirm eta" },
  { from: "Aryana.Robles@coxautoinc.com", subject: "5J8TB4H35EL019938", card: false, note: "cox VIN subject (no signal)" },
  { from: "Jeffrey.Vaneekhoven@coxautoinc.com", subject: "Update needed", card: false, note: "cox update needed" },
  { from: "Katrina.Randall@coxautoinc.com", subject: "B26180C02683  Need Moved CT to MD", card: false, note: "cox need moved" },
  { from: "Angela.Humphrey@coxautoinc.com", subject: "Follow Up on Load Bid B26189C09607 - 2017 Mercedes-Benz Metris", card: false, note: "cox load bid" },
  { from: "APSharedServices@coxautoinc.com", subject: "[No Reply] Thank you for contacting us! ServiceNow ticket RITM5361828", card: false, note: "servicenow ticket" },
  // Syngin assignments + notes — DROP.
  { from: "carianne.davidow@syngin.com", subject: "Vehicle Assignment Confirmation", card: false, note: "syngin assignment 1" },
  { from: "carianne.davidow@syngin.com", subject: "Syngin - 3C7WRNALXGG145321 - Note", card: false, note: "syngin note 1" },
  { from: "megan.toler@syngin.com", subject: "Syngin - 3C7WRNALXGG145321 - Note", card: false, note: "syngin note 2" },
  // ACERTUS dispatch / maintenance / opportunities / load-assigned — DROP.
  { from: "dispatch@acertusdelivers.com", subject: "ACERTUS Documentation - Order 17532633", card: false, note: "acertus documentation (PDF ratecon)" },
  { from: "dispatch@acertusdelivers.com", subject: "ACERTUS order 17552383 available for $1,600 from WAVERLY, NY 14892", card: false, note: "acertus load offer" },
  { from: "dispatch@acertusdelivers.com", subject: "Load Assigned - E-Signature Acceptance Requested (Order 17532633)", card: false, note: "acertus load assigned" },
  { from: "care@acertusdelivers.com", subject: "ACERTUS-Scheduled System Maintenance - July 12", card: false, note: "acertus maintenance" },
  { from: "Victoria.Blount@acertusdelivers.com", subject: "Load Opportunities in Jessup, MD", card: false, note: "acertus opportunities" },
  // DECLINE notice (prod 2026-07-11, verbatim shape) — DROP: names a load id + payment word
  // + $-amount, but "was declined" = NO money moved. Fabricated a $550 evidence row + an
  // amount-only "high confidence" AI hint before the NEGATIVE_OUTCOME_RE guard.
  {
    from: "notifications@superdispatch.com",
    subject: "Your request for Load 5682436 was declined",
    text: "Your request for Load 5682436\nwas declined\nReason\nBroker/Shipper did not provide a reason\nLoad ID 5682436\nRequested Payment $550\nDirect deposit · 2 Business Days",
    card: false,
    note: "declined load-request notice (negative outcome)",
  },
  {
    from: "billing@acertusdelivers.com",
    subject: "Payment request rejected for order 17599999",
    text: "Your payment request was rejected. Requested amount $425.00.",
    card: false,
    note: "known-payer decline (negative outcome beats tier-1 subject intent)",
  },
  // BATCH remittance with a cancelled/declined SIBLING line (skeptic-caught recall trap):
  // the decline veto is SUBJECT-anchored, so a real payment email that merely MENTIONS a
  // cancelled load mid-body must still collect (and, zero-yield, still card). Killing the
  // whole email here silently dropped real money — the collection-first violation.
  {
    from: "ap@somebroker.com",
    subject: "Weekly Remittance Advice",
    text: "Load #575112 paid $1,200.00\nLoad #100455 was declined - no payment\nLoad #778899 paid $525.00",
    card: true,
    note: "batch remittance with declined sibling line still collects/cards",
  },
  // NEGATIVE-DOCUMENT FAMILY (PR-5) — the sibling classes that would card-as-payment today,
  // each headline-anchored and DROPPED like a decline: void/cancellation confirmations,
  // chargebacks/reversals, quotes/rate-cons, payment-failures. Each names a load id + payment
  // word + $-amount in the body (a positive net would admit it) yet no INBOUND money exists.
  {
    from: "billing@acertusdelivers.com",
    subject: "Payment #4471 has been voided",
    text: "Payment #4471 for order 17660012 in the amount of $1,375.00 has been voided.\nDirect deposit",
    card: false,
    note: "void confirmation (money clawed back; 'Direct deposit' positive token in body must not save it)",
  },
  {
    from: "ap@somebroker.com",
    subject: "Cancellation of payment for load 31577-40021",
    text: "Your payment was cancelled and reversed on 09/02/2026.\nLoad 31577-40021\nAmount $825.50",
    card: false,
    note: "cancellation confirmation (headline-anchored; 'cancelled' safe as a SUBJECT verb)",
  },
  {
    from: "risk@triumphpay.com",
    subject: "Chargeback initiated on invoice 5099",
    text: "A chargeback has been initiated for invoice 5099, order 17601234.\nDisputed amount: $2,100.00\nfunds have been recalled",
    card: false,
    note: "chargeback / funds recalled (money went the wrong way)",
  },
  {
    from: "ap@somebroker.com",
    subject: "Returned payment - NSF for order 883311",
    text: "Your ACH return notice: the payment for order 883311 was returned.\nNon-Sufficient Funds (NSF)\nAmount $940.00",
    card: false,
    note: "ACH return / NSF (returned payment is not inbound money)",
  },
  {
    from: "dispatch@acertusdelivers.com",
    subject: "Quote #123 for $1,600",
    text: "Here is your quote for the requested haul.\nQuote #123\nOrder 17552383\nRate: $1,600.00\nThis is an estimate only.",
    card: false,
    note: "quote/estimate document (a price offer, not a payment — rate cons are not remittances)",
  },
  {
    from: "billing@acertusdelivers.com",
    subject: "Rate confirmation for order 17588090",
    text: "Rate confirmation\nOrder 17588090\nAgreed rate $1,450.00\nsign and return to accept",
    card: false,
    note: "rate confirmation (legit ops mail; the veto blocks the LLM fallback from fabricating)",
  },
  {
    from: "billing@acertusdelivers.com",
    subject: "Payment failed for invoice 5142",
    text: "Your payment for invoice 5142, order 17612001, could not be processed.\nAmount $1,210.00",
    card: false,
    note: "payment-failure (the transaction failed to complete; no money moved)",
  },
  {
    from: "ap@somebroker.com",
    subject: "We could not process your payment",
    text: "Unfortunately we could not process your payment for order 17633455.\nRequested amount $760.00\nInsufficient funds",
    card: false,
    note: "payment-failure (could-not-process / insufficient funds)",
  },
  // ADVERSARIAL POSITIVES — real payments carrying a negative TOKEN. Headline anchoring keeps
  // them positive: a plain 'Remittance Advice' subject with a voided SIBLING line still cards.
  {
    from: "ap@somebroker.com",
    subject: "Remittance Advice - week of 09/01",
    text: "Order #661001 paid $1,300.00 on 09/01/2026\nOrder #661002 was voided - no payment\nOrder #661003 paid $875.00 on 09/01/2026",
    card: true,
    note: "ADVERSARIAL POSITIVE: batch remittance with a voided sibling line still collects/cards (subject is not a void confirmation)",
  },
  {
    from: "ap@somebroker.com",
    subject: "Payment including reversal of earlier shortpay",
    text: "Payment was sent on 09/03/2026 for order #772210 in the amount of $1,150.00.\nOrder 772211 was also paid, $1,050.00.",
    card: true,
    note: "ADVERSARIAL POSITIVE: 'reversal of earlier shortpay' in subject is not a 'reversal of <payment-noun>' shape — real payment table still cards",
  },
];

describe("precision-v2 corpus truth table — card vs drop under the tightened bar", () => {
  for (const row of CORPUS) {
    it(`${row.card ? "CARD" : "DROP"}: ${row.from} "${row.subject}" — ${row.note}`, async () => {
      expect(await cardsOnZeroYield(row.from, row.subject, row.text ?? "")).toBe(row.card);
    });
  }

  it("sanity: an ACERTUS load offer is still COLLECTED (tier 1) — only the CARD is gated", async () => {
    const mail = await simpleParser(
      rfc822("dispatch@acertusdelivers.com", "ACERTUS order 17552383 available for $1,600 from WAVERLY, NY 14892")
    );
    const r = relevanceOf(mail, buildAllowlist());
    expect(r.tier).toBe(1); // collected + parse attempted; the raw email is archived
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(false); // but no card on zero yield
  });
});

/**
 * NEGATIVE-DOCUMENT FAMILY (PR-5) — the pure classifier, tested DIRECTLY (not through the
 * poller). Three assertions per class per THE LAW of headline anchoring:
 *   1. the HEADLINE shape FIRES (classifies to the class);
 *   2. the same negative words MID-BODY (a batch-remittance sibling line) do NOT fire — the
 *      recall-safety property that lets "cancelled/voided/reversed" be veto verbs at all;
 *   3. adversarial POSITIVES carrying a negative TOKEN classify as null (the skeptic-class that
 *      killed the first whole-body veto).
 * The poller prefixes "Subject: …" onto its blob; the manual-paste path uses the first non-empty
 * line. Both headline shapes are exercised.
 */
describe("classifyNegativeDocument — headline-anchored negative-document classifier (PR-5)", () => {
  // Each class: [label, a headline that MUST fire, expected class, a MID-BODY blob of the same
  // words that must NOT fire (a batch remittance's sibling line among a plain subject)].
  const CLASSES: [string, string, NegativeDocClass, string][] = [
    [
      "purchase-receipt",
      "Payment confirmed - Your purchase is completed\nUS$11,675.00",
      "purchase-receipt",
      "Subject: Remittance Advice\nOrder #661001 paid $1,300.00\nYour purchase is completed on another account",
    ],
    [
      "decline",
      "Subject: Your request for Load 5682436 was declined\nRequested Payment $550",
      "decline",
      "Subject: Weekly Remittance Advice\nLoad #575112 paid $1,200.00\nLoad #100455 was declined - no payment",
    ],
    [
      "void-cancellation (voided)",
      "Subject: Payment #4471 has been voided\nAmount $1,375.00",
      "void-cancellation",
      "Subject: Remittance Advice\nOrder #661001 paid $1,300.00\nOrder #661002 was voided - no payment",
    ],
    [
      "void-cancellation (cancellation of payment)",
      "Subject: Cancellation of payment for load 31577-40021\nAmount $825.50",
      "void-cancellation",
      "Subject: Payment Advice\nLoad 31577-40021 paid $825.50\nLoad 31577-40022 was cancelled - no payment",
    ],
    [
      "chargeback-reversal",
      "Subject: Chargeback initiated on invoice 5099\nDisputed amount: $2,100.00",
      "chargeback-reversal",
      "Subject: Remittance Advice\nInvoice 5098 paid $1,000.00\nInvoice 5099 chargeback pending - held",
    ],
    [
      "payment-failure",
      "Subject: Payment failed for invoice 5142\nAmount $1,210.00",
      "payment-failure",
      "Subject: Remittance Advice\nInvoice 5141 paid $900.00\nInvoice 5142 payment failed - retry",
    ],
    [
      "quote-estimate",
      "Subject: Quote #123 for $1,600\nThis is an estimate only.",
      "quote-estimate",
      "Subject: Remittance Advice\nOrder #772210 paid $1,150.00\nWe also sent your quote for the next haul.",
    ],
  ];

  for (const [label, headline, expectedClass, midBody] of CLASSES) {
    it(`[${label}] headline FIRES → class ${expectedClass}`, () => {
      const v = classifyNegativeDocument(headline);
      expect(v).toEqual({ negative: true, class: expectedClass });
      expect(isNegativeDocumentBlob(headline)).toBe(true);
    });
    it(`[${label}] the same words MID-BODY (plain remittance subject) do NOT fire`, () => {
      const v = classifyNegativeDocument(midBody);
      // A plain 'Remittance Advice'/'Payment Advice' subject is never a negative document — the
      // sibling line's negative words are body-only and must not veto the paid siblings.
      expect(v.negative).toBe(false);
      expect(v.class).toBeNull();
    });
  }

  it("isDeclineNoticeBlob is now the 'decline' member of classifyNegativeDocument", () => {
    // The original guard's exact behavior is preserved (Gmail/manual/free-text intake depend on it).
    expect(isDeclineNoticeBlob("Subject: Your request for Load 5682436 was declined")).toBe(true);
    // A non-decline negative document is a negative document but NOT a decline.
    const voidBlob = "Subject: Payment #4471 has been voided";
    expect(isDeclineNoticeBlob(voidBlob)).toBe(false);
    expect(isNegativeDocumentBlob(voidBlob)).toBe(true);
    expect(classifyNegativeDocument(voidBlob).class).toBe("void-cancellation");
  });

  it("ADVERSARIAL POSITIVES carrying a negative TOKEN classify as null (the skeptic-class)", () => {
    // 1) 'reversal of earlier shortpay' in the SUBJECT is not a 'reversal of <payment-noun>'.
    expect(
      classifyNegativeDocument("Subject: Payment including reversal of earlier shortpay\nOrder #772210 paid $1,150.00")
    ).toEqual({ negative: false, class: null });
    // 2) a paid notice whose BODY mentions 'your quote was accepted' (quote is body-only).
    expect(
      classifyNegativeDocument("Subject: Payment sent for order 883420\nyour quote was accepted and payment has been issued")
    ).toEqual({ negative: false, class: null });
    // 3) a real remittance whose subject is plain, body lists a voided sibling.
    expect(
      classifyNegativeDocument("Subject: Remittance Advice\nOrder #661001 paid $1,300.00\nOrder #661002 was voided - no payment")
    ).toEqual({ negative: false, class: null });
  });

  it("empty / null / whitespace blobs are never negative (pure, total)", () => {
    for (const blob of [null, undefined, "", "   ", "\n\n"]) {
      expect(classifyNegativeDocument(blob)).toEqual({ negative: false, class: null });
      expect(isNegativeDocumentBlob(blob)).toBe(false);
      expect(isDeclineNoticeBlob(blob)).toBe(false);
    }
  });

  it("a plain positive remittance headline (no negative words) classifies as null", () => {
    for (const headline of [
      "Subject: Remittance Advice - week of 09/01",
      "Subject: Payment sent for order 883420",
      "Payment was sent on 8/22/2026 for order #575112 in the amount of $1,200.00.",
    ]) {
      expect(classifyNegativeDocument(headline)).toEqual({ negative: false, class: null });
    }
  });

  it("classifies the live Ritchie Bros paste as outbound before the positive-payment override", () => {
    expect(
      classifyNegativeDocument("Payment confirmed - Your purchase is completed\nTotal US$5,890.00")
    ).toEqual({ negative: true, class: "purchase-receipt" });
  });
});

/**
 * THE SKEPTIC KILL-LIST (PR-5 adversarial-review rework). The FIRST cut of the family regexes
 * tested token PRESENCE ("nsf", "chargeback", "your quote", bare "insufficient funds", "voided
 * check") and a measured skeptic run showed 17/26 realistic REMITTANCE headlines vetoing — real
 * money silently dropped. The fix: a POSITIVE-SETTLEMENT headline override (checked FIRST) +
 * every arm shape-tightened to the primary-predicate (linking-verb) form. Every headline below
 * is a REAL payment carrying a negative token; classifyNegativeDocument MUST return null for
 * all of them, forever. Email-path ("Subject: …") and paste-path (bare first line) forms both
 * appear — the classifier judges the headline identically.
 */
describe("classifyNegativeDocument — skeptic kill-list: positive remittance headlines must NOT veto", () => {
  const KILL_HEADLINES: [string, string][] = [
    ["Subject: Payment confirmation — NSF fee deducted", "bare-nsf kill: fee note on a confirmation"],
    ["Subject: Weekly remittance — 1 chargeback netted out, total $12,400", "bare-chargeback kill: netted batch"],
    ["Subject: ACH return resolved — payment reissued", "bare-ach-return kill: reissue after return"],
    ["Subject: Your quote is now paid in full", "your-quote arm kill: settled quote"],
    ["Subject: Payment processed for your quote #8821, $2,400", "your-quote arm kill: payment referencing its quote"],
    ["Subject: Estimate paid in full, order #123, $500", "quote arm-A kill: override beats the shape match"],
    ["Subject: Quote 4412 accepted — payment sent $1,600", "quote token kill: accepted-and-paid hybrid"],
    ["Subject: Remittance — insufficient funds issue resolved, paid $900", "bare-insufficient-funds kill"],
    ["Subject: ACH payment — replaces the voided check from last week", "voided-check no-linking-verb kill: a reissue"],
    ["Quote: $1,600", "paste first line: no document id — not a quote announcement"],
    ["Estimate #4412 - $1,600 paid", "paste first line: override beats the estimate shape"],
    ["NSF resolved", "paste first line: bare NSF token"],
    ["Subject: Remittance advice — chargeback deducted from batch total", "remittance-advice override"],
    ["Subject: Payment issued — replaces cancelled check #2210", "payment-issued override beats 'cancelled check'"],
    ["Subject: Weekly settlement — 2 loads netted against returned item fee", "netted override; bare 'returned item' gone"],
    ["Subject: Payment made for invoice 5099 — prior NSF cleared", "payment-made override"],
    ["Subject: Direct deposit completed — order 17601234 paid $2,100.00", "paid override on a deposit notice"],
  ];

  for (const [headline, why] of KILL_HEADLINES) {
    it(`null: ${headline} — ${why}`, () => {
      expect(classifyNegativeDocument(headline)).toEqual({ negative: false, class: null });
      expect(isNegativeDocumentBlob(headline)).toBe(false);
    });
  }

  it("the override is HEADLINE-only: settlement verbs in the BODY do not flip a negative doc", () => {
    // A real void notice whose body mentions the original payment ("was paid on 08/01") must
    // still veto — only the HEADLINE's settlement verbs override.
    expect(
      classifyNegativeDocument("Subject: Payment #4471 has been voided\nThe original payment was paid on 08/01/2026.")
    ).toEqual({ negative: true, class: "void-cancellation" });
  });
});

describe("load-offer / shipping-documents headline classes (billing audit 2026-09-10)", () => {
  it("vetoes the real offer and paperwork subjects", () => {
    for (const subject of [
      "HELP WITH LOAD 16671327 - CANANDAIGUA, NY TO WOODBRIDGE, VA",
      "NEED TRANSPORT FOR A AUDI Q5 FROM BOSTON, MA TO EATONTOWN, NJ PAYING $450 ON ORDER 17541017 - MUST DELIVER BY 6/30",
      "Load offer from Preowned Auto Logistics, Inc.: 715210",
    ]) expect(classifyNegativeDocument(`Subject: ${subject}\nbody`).class).toBe("load-offer");
    for (const subject of ["Documents for Load #57704", "FW: 4902451 Sale Documents from Manheim"]) {
      expect(classifyNegativeDocument(`Subject: ${subject}\nbody`).class).toBe("shipping-documents");
    }
  });

  it("does not veto a payer asking for help about a remittance", () => {
    expect(classifyNegativeDocument("Subject: RE: Need help - remittance for invoice 12345 attached\nbody").negative).toBe(false);
  });
});

