import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Pure relevance and noise policy for connected Gmail API messages. Mailparser
 * is real: every case starts as raw RFC 822 bytes, matching the OAuth API's
 * `messages.get(format=raw)` boundary.
 */

import {
  state,
  fakeTx,
  isNoiseSenderPure,
  resetHarnessState,
  setDefaultEnv,
  restoreEnv,
  rfc822,
  rfc822WithAttachment,
  intakeEvidence,
  intakeDrafts,
  readAttachmentDocument,
  readPdfText,
  uploadDocumentBytes,
  createDocumentRow,
} from "./gmail-message-intake.test-harness";

// Mocks are registered per test file; the shared harness owns only state/functions.
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/gmail/document-source", () => ({
  recordConnectedGmailDocument: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/recon-agent/intake", () => ({
  intakeEvidence: (o: string, t: string, opts?: unknown) => intakeEvidence(o, t, opts),
}));
vi.mock("@/lib/recon-agent/intake-drafts", () => ({
  intakeDrafts: (o: string, d: unknown, opts?: unknown) => intakeDrafts(o, d, opts),
  AMOUNT_UNVERIFIED_KEY: "amountUnverified",
}));
vi.mock("@/lib/recon-agent/ocr-extract", () => ({
  readAttachmentDocument: (b: Buffer, m: string) => readAttachmentDocument(b, m),
}));
vi.mock("@/lib/recon-agent/config", () => ({
  getReconNoiseSenders: async () => state.noiseSenders,
  isNoiseSender: isNoiseSenderPure,
}));
vi.mock("@/lib/verification/read-pdf-text", () => ({ readPdfText: (b: Buffer) => readPdfText(b) }));
vi.mock("@/lib/documents", () => ({
  uploadDocumentBytes: (b: Buffer, o: unknown) => uploadDocumentBytes(b, o),
  createDocumentRow: (tx: unknown, i: unknown) => createDocumentRow(tx, i),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));
import {
  relevanceOf,
  buildAllowlist,
  senderDomain,
  readAuthResults,
  extractBlobs,
  hasStrongCardSignal,
  isBulkMail,
  isNoiseOnlyKnownPayer,
  isStoredCardNoise,
} from "./gmail-message-intake";
import { simpleParser } from "mailparser";

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  resetHarnessState();
  savedEnv = setDefaultEnv();
});

afterEach(() => {
  restoreEnv(savedEnv);
});

// ── PURE relevance helpers ────────────────────────────────────────────────────────────
describe("relevanceOf — the two-tier net", () => {
  it("tier-1: an allowlisted sender domain is collected", async () => {
    const mail = await simpleParser(rfc822({ from: "pay@manheim.com", subject: "hi", text: "no money words" }));
    const r = relevanceOf(mail, buildAllowlist());
    expect(r.tier).toBe(1);
  });

  it("tier-1: a SUBDOMAIN of an allowlisted domain matches", async () => {
    const mail = await simpleParser(rfc822({ from: "noreply@pay.manheim.com", subject: "x", text: "" }));
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe(1);
  });

  it("RECON_GMAIL_ALLOWLIST extends the tier-1 domains", async () => {
    process.env.RECON_GMAIL_ALLOWLIST = "newbroker.io, another.com";
    const mail = await simpleParser(rfc822({ from: "ap@newbroker.io", subject: "x", text: "" }));
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe(1);
  });

  it("tier-2: an unknown sender with a payment word + a $-amount is COLLECTED", async () => {
    const mail = await simpleParser(
      rfc822({ from: "billing@randomco.example", subject: "Remittance advice", text: "We sent payment of $1,200.00." })
    );
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe(2);
  });

  // FINDING (false-negative): the tier-2 admission gate runs BEFORE parse, so a too-narrow
  // regex there DROPS real prose remittances as noise. The free-text adapter (Anew/Sherpa/
  // TurnTime — all UNKNOWN tier-2 senders) parses exactly these shapes; each MUST be tier-2
  // (collected), never "skip". The tight PAYMENT_INTENT_RE fails these because a word sits
  // between "payment" and its verb ("payment WAS sent", "your payment of"); the broader
  // PAYMENT_WORD_RE (bare payment/paid) admits them, and the co-required $-amount + the
  // bulk-mail kill switch carry the precision.
  const FREE_TEXT_PROSE_REMITTANCES = [
    "Payment was sent on 8/22/2026 for order #575112 in the amount of $1,200.00.",
    "Order 883210 was also paid, $950.00, on 08/23/2026.",
    "Payment of $1,200.00 for order #575112",
    "We processed your payment of $2,300.00 for order 883210",
  ];
  for (const body of FREE_TEXT_PROSE_REMITTANCES) {
    it(`tier-2 COLLECT (not skip): free-text prose remittance "${body.slice(0, 40)}…"`, async () => {
      // Neutral subject on purpose: the payment word must be found in the BODY (the free-
      // text carrier), proving the gate reads body text, not just the subject.
      const mail = await simpleParser(
        rfc822({ from: "ap@anew-unknown.example", subject: "FW: re your account", text: body })
      );
      // MUST be collected (tier 2) so extractBlobs/intake runs — dropping to "skip" here
      // is lost money evidence (the finding's worst outcome).
      expect(relevanceOf(mail, buildAllowlist()).tier).toBe(2);
    });
  }

  it("skip: pure noise (no known domain, no payment-word+amount) is dropped", async () => {
    const mail = await simpleParser(
      rfc822({ from: "newsletter@marketing.example", subject: "Our Q3 webinar!", text: "Join us to learn more." })
    );
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe("skip");
  });

  it("spoof-relevant: a From spoofing a payer domain is still tier-1 (never dropped) — auth is recorded, not gating", async () => {
    // The From header is spoofable; the net still COLLECTS it (human gates money). The
    // Authentication-Results header is read + recorded so a human can weigh it.
    const mail = await simpleParser(
      rfc822({
        from: "attacker@manheim.com",
        subject: "urgent payment",
        text: "$5,000.00",
        authResults: "mx.google.com; dkim=fail; spf=softfail",
      })
    );
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe(1);
    expect(readAuthResults(mail)).toEqual({ dkim: "fail", spf: "softfail" });
  });

  it("senderDomain lowercases and extracts the domain", async () => {
    const mail = await simpleParser(rfc822({ from: "AP@Manheim.COM", subject: "x", text: "" }));
    expect(senderDomain(mail)).toBe("manheim.com");
  });
});

// ── PR #223 REMITTANCE-INTENT GATE — every prod noise example is a regression fixture ──
describe("relevanceOf — remittance-intent gate (PR #223): known-payer domain ALONE does not card", () => {
  const allow = () => buildAllowlist();

  /** Each real prod example: a KNOWN payer domain (tier 1, still COLLECTED) whose ops/
   *  marketing subject carries NO payment intent → cardOnZeroYield MUST be false (a
   *  zero-yield parse is logged, not carded). This is the fix for the ~50 junk cards. */
  const KNOWN_PAYER_NOISE: { from: string; subject: string; note: string }[] = [
    { from: "metroloads-verify@acertusdelivers.com", subject: "Metroloads Update Driver", note: "x6 near-identical" },
    { from: "no-reply@acertusdelivers.com", subject: "Your authentication code", note: "OTP x3" },
    { from: "Mollye.Tatom@acertusdelivers.com", subject: "17585493 - Status Update", note: "ops status" },
    { from: "dispatch@acertusdelivers.com", subject: "ACERTUS order available from PLEASANTVILLE, NJ 08232", note: "load offer" },
    { from: "transport@acvauctions.com", subject: "ACV Transport Dispatch Confirmation", note: "dispatch confirm" },
    { from: "jdietz@acvauctions.com", subject: "[ACV] Please Update Status (4+ Days Past Initial ETA)", note: "status nag" },
    { from: "canserv-no-reply@carsarrive.com", subject: "ATTENTION: CarsArrive has recommended loads for you!", note: "recommended loads" },
    { from: "carrier-support@syngin.com", subject: "**URGENT** SYNGIN: TRANSPORT STATUS", note: "transport status" },
    { from: "carrier-support@syngin.com", subject: "SYNGIN - Transport On Hold / Canceled - 1FMSK7DH7MGA65707", note: "on hold" },
    { from: "carianne.davidow@syngin.com", subject: "Vehicle Assignment Confirmation", note: "assignment confirm" },
    { from: "Mary.Rice@coxautoinc.com", subject: "Automatic reply: Load Request", note: "autoresponder" },
  ];

  for (const ex of KNOWN_PAYER_NOISE) {
    it(`NOISE (known payer, no card on zero-yield): ${ex.from} "${ex.subject}" — ${ex.note}`, async () => {
      const mail = await simpleParser(rfc822({ from: ex.from, subject: ex.subject, text: "" }));
      const r = relevanceOf(mail, allow());
      // Still tier-1 (COLLECTED + parse attempted) but must NOT card on zero yield.
      expect(r.tier).toBe(1);
      expect(r.tier === 1 && r.cardOnZeroYield).toBe(false);
    });
  }

  /** Tier-2 false positives: UNKNOWN marketing senders with a promo subject (and even a
   *  $-amount) must be classified SKIP by the bulk-mail kill switch. */
  const TIER2_MARKETING: { from: string; subject: string; headers?: Record<string, string> }[] = [
    { from: "HarborFreight@e.harborfreight.com", subject: "NEW PRODUCT ALERT", headers: { "List-Unsubscribe": "<mailto:u@e.harborfreight.com>" } },
    { from: "advanceauto@email-advanceautoparts.com", subject: "Don't Sweat Your Next Tune-Up", headers: { "List-Unsubscribe": "<https://x/u>" } },
    { from: "info@palmoves.com", subject: "Re: Load available for pickup!", headers: {} },
  ];

  for (const ex of TIER2_MARKETING) {
    it(`NOISE (tier-2 marketing false positive → skip): ${ex.from} "${ex.subject}"`, async () => {
      const mail = await simpleParser(
        rfc822({ from: ex.from, subject: ex.subject, text: "Big savings inside — $50 off your order!", headers: ex.headers })
      );
      expect(relevanceOf(mail, allow()).tier).toBe("skip");
    });
  }

  it("skips a CarMax offer whose get-paid copy and offer price are not a remittance", async () => {
    const mail = await simpleParser(rfc822({
      from: "CarMax@email-carmax.com",
      subject: "Your Hyundai Elantra offer is ready!",
      text: "Get paid on the spot today. Bring your Hyundai to CarMax to redeem your $12,600 offer.",
    }));
    expect(relevanceOf(mail, allow()).tier).toBe("skip");
  });

  it("POSITIVE: a known payer with a real remittance subject DOES card on zero-yield", async () => {
    const mail = await simpleParser(
      rfc822({ from: "pay@manheim.com", subject: "Remittance advice — payment processed", text: "See details." })
    );
    const r = relevanceOf(mail, allow());
    expect(r.tier).toBe(1);
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(true);
  });

  it("POSITIVE: a known payer with a CSV attachment cards on zero-yield even with an ops subject", async () => {
    const raw = rfc822WithAttachment({
      from: "pay@manheim.com",
      subject: "Status Update", // ops-y subject
      body: "see attached",
      attachment: { contentType: "text/csv", filename: "remit.csv", content: "Order,Amount\n1,2" },
    });
    const mail = await simpleParser(raw);
    const r = relevanceOf(mail, allow());
    expect(r.tier).toBe(1);
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(true); // attachment shape ⇒ intent
  });

  it("hasStrongCardSignal: subject-intent / ACH subject / body word+amount are strong; a load offer and body-only word are not", async () => {
    // (a) subject-alone payment intent.
    const intent = await simpleParser(rfc822({ from: "x@y.com", subject: "VENDPYMT 0098231", text: "" }));
    expect(hasStrongCardSignal(intent)).toBe(true);
    const ach = await simpleParser(rfc822({ from: "x@y.com", subject: "ACH payment sent", text: "" }));
    expect(hasStrongCardSignal(ach)).toBe(true);
    // (d) body payment WORD + $-amount is strong even on a neutral subject.
    const bodyWordAmount = await simpleParser(
      rfc822({ from: "x@y.com", subject: "hello", text: "Payment was sent, $1,200.00 for your load." })
    );
    expect(hasStrongCardSignal(bodyWordAmount)).toBe(true);
    // A load offer subject with no body signal → NOT strong.
    const offer = await simpleParser(rfc822({ from: "x@y.com", subject: "order available from NJ", text: "" }));
    expect(hasStrongCardSignal(offer)).toBe(false);
    // A body payment WORD with NO amount → NOT strong (the ops-chatter false-positive class).
    const wordOnly = await simpleParser(
      rfc822({ from: "x@y.com", subject: "status", text: "Your payment is being processed." })
    );
    expect(hasStrongCardSignal(wordOnly)).toBe(false);
  });

  // ── MARKUP-IN-THE-TEXT-PART (audit 2026-08-03) ─────────────────────────────────────────
  // Super Dispatch serves raw HTML inside a part declared text/plain, so mailparser's `text`
  // was 44KB of tags and every adapter saw markup instead of the payment sentence.
  it("extractBlobs converts a body that arrived as MARKUP into readable text", async () => {
    const html =
      "<html><body><table><tr><td>You got SuperPaid!</td></tr>" +
      "<tr><td>You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735</td></tr>" +
      "</table></body></html>";
    const mail = await simpleParser(rfc822({ from: "paperless@superdispatch.com", subject: "$500.00 SuperPay from MBA Logistics LLC", text: html }));
    const { blobs } = await extractBlobs(mail);
    expect(blobs).toHaveLength(1);
    expect(blobs[0].text).toContain("You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735");
    expect(blobs[0].text).not.toContain("<td>");
  });

  it("isBulkMail: List-Unsubscribe, Precedence:bulk, marketing subdomain, promo token", async () => {
    const lu = await simpleParser(rfc822({ from: "a@b.com", subject: "x", text: "", headers: { "List-Unsubscribe": "<mailto:u@b>" } }));
    expect(isBulkMail(lu)).toBe(true);
    const prec = await simpleParser(rfc822({ from: "a@b.com", subject: "x", text: "", headers: { Precedence: "bulk" } }));
    expect(isBulkMail(prec)).toBe(true);
    const sub = await simpleParser(rfc822({ from: "sales@email-foo.com", subject: "x", text: "" }));
    expect(isBulkMail(sub)).toBe(true);
    const promo = await simpleParser(rfc822({ from: "a@b.com", subject: "50% off clearance sale", text: "" }));
    expect(isBulkMail(promo)).toBe(true);
    const plain = await simpleParser(rfc822({ from: "ap@b.com", subject: "remittance advice", text: "payment $10.00" }));
    expect(isBulkMail(plain)).toBe(false);
  });

  it("isBulkMail: a genuine payment-intent signal VETOES a SOFT bulk kill (finding: don't drop a real remittance from a mail./news. subdomain or using 'alert')", async () => {
    // Soft signal (marketing subdomain) BUT genuine remittance intent → NOT bulk.
    const subdomainRemit = await simpleParser(
      rfc822({ from: "ap@mail.broker.example", subject: "Remittance advice", text: "We sent an ACH payment of $1,200.00." })
    );
    expect(isBulkMail(subdomainRemit)).toBe(false);
    // Soft signal (promo token "alert") BUT genuine remittance intent → NOT bulk.
    const alertRemit = await simpleParser(
      rfc822({ from: "ap@broker.example", subject: "Payment alert: remittance advice", text: "ACH remittance of $500.00." })
    );
    expect(isBulkMail(alertRemit)).toBe(false);
    // A HARD structural marker (List-Unsubscribe) is NOT vetoed by payment intent.
    const hardMarker = await simpleParser(
      rfc822({ from: "ap@broker.example", subject: "Remittance advice", text: "ACH payment $500.00", headers: { "List-Unsubscribe": "<mailto:u@x>" } })
    );
    expect(isBulkMail(hardMarker)).toBe(true);
  });

  // ── ESP-BORNE REMITTANCE (audit 2026-08-03) ────────────────────────────────────────────
  // Syngin sends every remittance through NetSuite/Oracle, which stamps List-Unsubscribe on
  // ALL its mail. The hard-marker kill kept ALL 96 real Syngin vouchers out of the pipeline,
  // so no Syngin payment was ever booked ($16,200 of open invoices already paid).
  describe("isBulkMail: the transactional-ESP exemption", () => {
    const voucher = {
      contentType: "application/pdf",
      filename: "VENDPYMT190392.pdf",
      content: "%PDF-1.4 remittance",
    };

    it("does NOT kill a payment-intent SUBJECT carrying a voucher attachment, despite List-Unsubscribe", async () => {
      const mail = await simpleParser(
        rfc822WithAttachment({
          from: "system@sent-via.netsuite.com",
          subject: "Payment Notification From Syngin Technology LLC",
          body: "", // the real ones are body-EMPTY; all detail is in the PDF
          attachment: voucher,
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      expect(isBulkMail(mail)).toBe(false);
    });

    it("STILL kills a List-Unsubscribe email whose subject has no payment intent", async () => {
      const mail = await simpleParser(
        rfc822WithAttachment({
          from: "news@marketing.example",
          subject: "Your August newsletter",
          body: "Read our latest update.",
          attachment: { contentType: "application/pdf", filename: "newsletter.pdf", content: "%PDF-1.4" },
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      expect(isBulkMail(mail)).toBe(true);
    });

    it("STILL kills a payment-intent subject with NO attachment (both conditions required)", async () => {
      const mail = await simpleParser(
        rfc822({
          from: "system@sent-via.netsuite.com",
          subject: "Payment Notification From Someone",
          text: "",
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      expect(isBulkMail(mail)).toBe(true);
    });

    it("ADMITS a payment-intent subject that NAMES AN AMOUNT, with no attachment (SuperPay)", async () => {
      // Super Dispatch's transactional payment notice: List-Unsubscribe, no attachment, and
      // the whole payment stated in the subject. The hard bulk kill dropped all 18 of these.
      const mail = await simpleParser(
        rfc822({
          from: "paperless@superdispatch.com",
          subject: "$500.00 SuperPay from MBA Logistics LLC",
          text: "You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735",
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      expect(isBulkMail(mail)).toBe(false);
      const rel = relevanceOf(mail, buildAllowlist());
      expect(rel.tier).toBe(2);
    });

    it("STILL kills marketing copy that merely mentions a dollar figure", async () => {
      const mail = await simpleParser(
        rfc822({
          from: "news@marketing.example",
          subject: "Save $50 today — clearance sale",
          text: "Shop now.",
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      expect(isBulkMail(mail)).toBe(true);
    });

    it("relevanceOf ADMITS the Syngin voucher at tier 2 even though its body names no amount", async () => {
      const mail = await simpleParser(
        rfc822WithAttachment({
          from: "system@sent-via.netsuite.com",
          subject: "Payment Notification From Syngin Technology LLC",
          body: "",
          attachment: voucher,
          headers: { "List-Unsubscribe": "<https://esp.example/unsub>" },
        })
      );
      const rel = relevanceOf(mail, buildAllowlist());
      expect(rel.tier).toBe(2);
      expect(rel.tier !== "skip" && rel.cardOnZeroYield).toBe(true);
    });
  });

  it("relevanceOf: an unknown broker from a mail. subdomain with real remittance intent + amount is COLLECTED (tier-2), not skipped", async () => {
    const mail = await simpleParser(
      rfc822({ from: "ap@mail.newbroker.example", subject: "Payment alert", text: "ACH remittance sent — $1,200.00 for order 998877." })
    );
    expect(relevanceOf(mail, buildAllowlist()).tier).toBe(2);
  });
});

// ── EXTRACTION VETO: known-payer newsletter/ops-noise never mints phantom evidence ──────
describe("isNoiseOnlyKnownPayer — the newsletter extraction veto (2026-07-13 phantom-evidence fix)", () => {
  const allow = () => buildAllowlist();

  it("VETOES the exact CarsArrive 'recommended loads' newsletter that minted 39 phantom rows", async () => {
    // The measured bug: this tier-1 marketing blast was parsed and the extractor mined
    // advertised load IDs + offered rates into 39 PaymentEvidence rows. It must be vetoed.
    const mail = await simpleParser(
      rfc822({ from: "canserv-no-reply@carsarrive.com", subject: "ATTENTION: CarsArrive has recommended loads for you!", text: "Load 22433354 $280.00 available now!" })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
  });

  it("VETOES known-payer ops/noise subjects with no strong signal (dispatch confirm, status update, OTP)", async () => {
    const cases = [
      { from: "transport@acvauctions.com", subject: "ACV Transport Dispatch Confirmation" },
      { from: "Mollye.Tatom@acertusdelivers.com", subject: "17585493 - Status Update" },
      { from: "no-reply@acertusdelivers.com", subject: "Your authentication code" },
    ];
    for (const c of cases) {
      const mail = await simpleParser(rfc822({ from: c.from, subject: c.subject, text: "" }));
      expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
    }
  });

  it("VETOES a known-payer email carrying hard bulk markers (List-Unsubscribe) even with a neutral subject", async () => {
    const mail = await simpleParser(
      rfc822({ from: "news@carsarrive.com", subject: "Weekly update", text: "check out our loads", headers: { "List-Unsubscribe": "<mailto:u@carsarrive.com>" } })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
  });

  it("DOES NOT veto a real remittance from the same payer — a CSV attachment is a strong signal", async () => {
    const raw = rfc822WithAttachment({
      from: "carsarrivepayments@carsarrive.com",
      subject: "ATTENTION: CarsArrive has recommended loads for you!", // even a noise subject
      body: "see attached",
      attachment: { contentType: "text/csv", filename: "remit.csv", content: "Order,Amount\n22433354,280.00" },
    });
    const mail = await simpleParser(raw);
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(false); // CSV ⇒ strong signal ⇒ NOT vetoed
  });

  it("DOES NOT veto a real remittance — a body with a payment word AND a $-amount is a strong signal", async () => {
    const mail = await simpleParser(
      rfc822({ from: "carsarrivepayments@carsarrive.com", subject: "recommended loads", text: "Payment sent: $280.00 for order 22433354." })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(false);
  });

  it("DOES NOT veto an UNKNOWN sender (tier-2 / isBulkMail owns those, not this veto)", async () => {
    const mail = await simpleParser(
      rfc822({ from: "canserv-no-reply@totallyunknownbroker.example", subject: "recommended loads", text: "" })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(false); // not allowlisted ⇒ out of scope
  });

  it("DOES NOT veto a known payer with a clean remittance subject (real card path preserved)", async () => {
    const mail = await simpleParser(
      rfc822({ from: "pay@manheim.com", subject: "Remittance advice — payment processed", text: "See details." })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(false);
  });

  // A generic container does not prove money direction. Live ratecons and assignments arrive as
  // XLSX/PDF/images too, so an operations subject needs an explicit remittance signal.
  it("VETOES: a generic XLSX under an operations subject with no inbound-payment signal", async () => {
    const raw = rfc822WithAttachment({
      from: "Mollye.Tatom@acertusdelivers.com",
      subject: "17585493 - Status Update",
      body: "see attached statement",
      attachment: { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: "remittance.xlsx", content: "binary-xlsx-bytes-here" },
    });
    const mail = await simpleParser(raw);
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
  });

  it("VETOES: a generically-named PDF under an operations subject", async () => {
    const raw = rfc822WithAttachment({
      from: "transport@acvauctions.com",
      subject: "ACV Transport Dispatch Confirmation", // noise subject
      body: "please see attached",
      attachment: { contentType: "application/pdf", filename: "document.pdf", content: "%PDF-1.4 fake bytes" },
    });
    const mail = await simpleParser(raw);
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
  });

  it("VETOES: a generic scanned image under an operations subject", async () => {
    const raw = rfc822WithAttachment({
      from: "canserv-no-reply@carsarrive.com",
      subject: "recommended loads",
      body: "",
      attachment: { contentType: "image/png", filename: "scan.png", content: "x".repeat(20 * 1024) }, // ≥15KB floor
    });
    const mail = await simpleParser(raw);
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true);
  });

  it("DOES NOT veto: a body-only remittance with a BARE decimal amount (no $) under a noise subject", async () => {
    // Skeptic residual gap: real remittance prose states money as a bare decimal ("remitted
    // 280.00"), which hasStrongCardSignal's $-required body arm misses but the extractor parses.
    const mail = await simpleParser(
      rfc822({ from: "Mollye.Tatom@acertusdelivers.com", subject: "17585493 - Status Update", text: "Order 17585493 remitted 280.00 today via ACH." })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(false); // bare-decimal amount ⇒ not vetoed
  });

  it("STILL vetoes: a bare LOAD ID (no cents) is not an amount — the newsletter is still noise", async () => {
    // Precision floor: a 5+ digit load id ("22433354") must NOT read as money, or the veto would
    // never fire on the actual newsletter (which is full of bare load ids).
    const mail = await simpleParser(
      rfc822({ from: "canserv-no-reply@carsarrive.com", subject: "recommended loads", text: "Load 22433354 available now — recommended for you!" })
    );
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true); // no 2-decimal amount ⇒ still vetoed
  });

  it("STILL vetoes: a sub-floor logo image (< floor) does NOT rescue a body-only newsletter", async () => {
    // A 2KB signature logo is NOT an extraction carrier — the newsletter is still body-only noise.
    const raw = rfc822WithAttachment({
      from: "canserv-no-reply@carsarrive.com",
      subject: "ATTENTION: CarsArrive has recommended loads for you!",
      body: "Load 22433354 $280.00 available!",
      attachment: { contentType: "image/png", filename: "logo.png", content: "x".repeat(2 * 1024) }, // < floor
    });
    const mail = await simpleParser(raw);
    expect(isNoiseOnlyKnownPayer(mail, allow())).toBe(true); // logo doesn't count ⇒ still vetoed
  });
});

// ── PR #223 stored-card noise reclassifier (drives the sweep self-cleanup) ──────────────
describe("isStoredCardNoise — subject-only re-classification of an open needs-review card", () => {
  it("classifies the prod ops/marketing subjects as noise", () => {
    expect(isStoredCardNoise({ from: "no-reply@acertusdelivers.com", subject: "Your authentication code" })).toBe(true);
    expect(isStoredCardNoise({ from: "Mollye.Tatom@acertusdelivers.com", subject: "17585493 - Status Update" })).toBe(true);
    expect(isStoredCardNoise({ from: "dispatch@acertusdelivers.com", subject: "ACERTUS order available from PLEASANTVILLE, NJ" })).toBe(true);
    expect(isStoredCardNoise({ from: "transport@acvauctions.com", subject: "ACV Transport Dispatch Confirmation" })).toBe(true);
    expect(isStoredCardNoise({ from: "canserv-no-reply@carsarrive.com", subject: "ATTENTION: CarsArrive has recommended loads for you!" })).toBe(true);
    expect(isStoredCardNoise({ from: "carrier-support@syngin.com", subject: "SYNGIN - Transport On Hold / Canceled - 1FMSK7DH7MGA65707" })).toBe(true);
    expect(isStoredCardNoise({ from: "HarborFreight@e.harborfreight.com", subject: "NEW PRODUCT ALERT" })).toBe(true);
    expect(isStoredCardNoise({ from: "Mary.Rice@coxautoinc.com", subject: "Automatic reply: Load Request" })).toBe(true);
  });

  it("KEEPS a card whose subject carries payment intent (never over-expires)", () => {
    expect(isStoredCardNoise({ from: "pay@manheim.com", subject: "Remittance advice" })).toBe(false);
    expect(isStoredCardNoise({ from: "pay@syngin.com", subject: "VENDPYMT 0098231 payment sent" })).toBe(false);
    expect(isStoredCardNoise({ from: "ap@broker.com", subject: "ACH payment processed" })).toBe(false);
  });

  it("KEEPS an unrecognized shape (conservative — only known noise is expired)", () => {
    expect(isStoredCardNoise({ from: "someone@broker.com", subject: "Question about load 12345" })).toBe(false);
  });
});
