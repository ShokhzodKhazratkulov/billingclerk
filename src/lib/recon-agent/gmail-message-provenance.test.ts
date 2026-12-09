import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Source-document dedupe and provenance threading for connected Gmail API messages. */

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

const recordConnectedGmailDocument = vi.hoisted(() => vi.fn());

// Mocks are registered per test file; the shared harness owns only state/functions.
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/gmail/document-source", () => ({
  recordConnectedGmailDocument: (...args: unknown[]) =>
    recordConnectedGmailDocument(...args),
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
  archiveEmailOnce,
  buildAllowlist,
  processGmailMessage,
} from "./gmail-message-intake";
import { simpleParser } from "mailparser";

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  resetHarnessState();
  recordConnectedGmailDocument.mockReset().mockResolvedValue(undefined);
  savedEnv = setDefaultEnv();
});

afterEach(() => {
  restoreEnv(savedEnv);
});

// ── PROVENANCE: archive-once + method/sourceDocumentId threading ───────────────────────
describe("archiveEmailOnce — sha256 dedupe (provenance PR)", () => {
  it("first call uploads + creates ONE Document; a second call with the SAME bytes reuses it", async () => {
    const raw = rfc822({ from: "pay@manheim.com", subject: "Remittance advice", text: "$100.00 payment order 1" });
    const mail = await simpleParser(raw);

    const id1 = await archiveEmailOnce("org1", mail, raw);
    expect(id1).toBe("doc1");
    expect(uploadDocumentBytes).toHaveBeenCalledTimes(1);
    expect(createDocumentRow).toHaveBeenCalledTimes(1);
    expect(state.documents).toHaveLength(1);

    // Second call, identical bytes → the (orgId, sha256) read finds the existing row: SAME id,
    // NO second upload, NO second Document (at-least-once redelivery must not duplicate).
    const id2 = await archiveEmailOnce("org1", mail, raw);
    expect(id2).toBe("doc1");
    expect(uploadDocumentBytes).toHaveBeenCalledTimes(1); // unchanged
    expect(createDocumentRow).toHaveBeenCalledTimes(1); // unchanged
    expect(state.documents).toHaveLength(1); // still one Document
  });

  it("returns null (never throws) when the R2 upload fails — best-effort, never blocks intake", async () => {
    uploadDocumentBytes.mockResolvedValueOnce(null); // storage outage
    const raw = rfc822({ from: "pay@manheim.com", subject: "x", text: "$1.00 payment order 2" });
    const id = await archiveEmailOnce("org1", await simpleParser(raw), raw);
    expect(id).toBeNull();
    expect(createDocumentRow).not.toHaveBeenCalled();
  });
});

describe("processGmailMessage — provenance threading (method + sourceDocumentId, doc reuse)", () => {
  it("retries a connected Gmail delivery before extraction when its original cannot be archived", async () => {
    uploadDocumentBytes.mockResolvedValueOnce(null);
    const raw = rfc822({
      from: "pay@manheim.com",
      subject: "Remittance advice",
      text: "$100.00 payment order 5",
    });

    await expect(
      processGmailMessage(
        "org1", raw, buildAllowlist(), [], { remaining: 2 },
        new Date("2026-08-19T12:00:00.000Z"), "gmail:connection:message-archive-failed",
        {
          gmailSource: {
            connectionId: "connection",
            messageId: "message-archive-failed",
            threadId: "thread-archive-failed",
          },
        }
      )
    ).rejects.toThrow(/could not be archived/);
    expect(intakeEvidence).not.toHaveBeenCalled();
    expect(recordConnectedGmailDocument).not.toHaveBeenCalled();
  });

  it("continues extraction when optional source-navigation stamping fails", async () => {
    const raw = rfc822({
      from: "pay@manheim.com",
      subject: "Remittance advice",
      text: "$100.00 payment order 5",
    });
    recordConnectedGmailDocument.mockRejectedValueOnce(
      new Error("different mailbox already owns this document proof")
    );
    intakeEvidence.mockResolvedValue({
      parsed: 1,
      matched: 1,
      cards: 1,
      deduped: 0,
      usedLlmFallback: false,
      rows: [],
    });

    await expect(
      processGmailMessage(
        "org1", raw, buildAllowlist(), [], { remaining: 2 },
        new Date("2026-08-19T12:00:00.000Z"), "gmail:connection:message-fail-safe",
        {
          gmailSource: {
            connectionId: "connection",
            messageId: "message-fail-safe",
            threadId: "thread-fail-safe",
          },
        }
      )
    ).resolves.toBeDefined();
    expect(intakeEvidence).toHaveBeenCalled();
  });

  it("threads the archived documentId + honest method into every intake call", async () => {
    // A tier-1 email with a text body → intake called with method 'email' + the archived
    // sourceDocumentId (the same id archiveEmailOnce minted). The body/subject blobs are the
    // sender's own text, so method is 'email' (never 'email-attachment').
    const raw = rfc822({
      from: "pay@manheim.com",
      subject: "Remittance advice",
      text: "$100.00 payment order 5",
    });
    intakeEvidence.mockResolvedValue({ parsed: 1, matched: 1, cards: 1, deduped: 0, usedLlmFallback: false, rows: [] });
    await processGmailMessage(
      "org1", raw, buildAllowlist(), [], { remaining: 2 },
      new Date("2026-08-19T12:00:00.000Z"), "gmail:connection:message-30",
      {
        gmailSource: {
          connectionId: "connection",
          messageId: "message-30",
          threadId: "thread-30",
        },
      }
    );
    expect(intakeEvidence).toHaveBeenCalled();
    for (const call of intakeEvidence.mock.calls) {
      const opts = call[2] as {
        method?: string;
        sourceDocumentId?: string | null;
        rawExtractForce?: Record<string, unknown>;
      };
      expect(opts.method).toBe("email"); // subject + body blobs → sender text
      expect(opts.sourceDocumentId).toBe("doc1"); // the archived Document id, threaded
      expect(opts.rawExtractForce).toMatchObject({
        gmailConnectionId: "connection",
        gmailMessageId: "message-30",
        gmailThreadId: "thread-30",
      });
    }
    expect(recordConnectedGmailDocument).toHaveBeenCalledWith({
      orgId: "org1",
      documentId: "doc1",
      gmailSource: {
        connectionId: "connection",
        messageId: "message-30",
        threadId: "thread-30",
      },
      raw,
      verifiedAt: new Date("2026-08-19T12:00:00.000Z"),
    });
  });

  it("labels an ATTACHMENT blob's intake call method 'email-attachment'", async () => {
    // ops-y subject + a CSV attachment: the subject/body blobs are 'email', the decoded CSV
    // blob is 'email-attachment'. Assert BOTH methods appear across the intake calls.
    const raw = rfc822WithAttachment({
      from: "pay@manheim.com",
      subject: "Status update",
      body: "See attached.",
      attachment: { contentType: "text/csv", filename: "remit.csv", content: "Order,Amount\n10233145,450.00" },
    });
    intakeEvidence.mockResolvedValue({ parsed: 1, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });
    await processGmailMessage(
      "org1", raw, buildAllowlist(), [], { remaining: 2 },
      new Date("2026-08-19T12:00:00.000Z"), "gmail:connection:message-31"
    );
    const methods = intakeEvidence.mock.calls.map((c) => (c[2] as { method?: string }).method);
    expect(methods).toContain("email"); // subject/body blobs
    expect(methods).toContain("email-attachment"); // the CSV attachment blob
    // Every call carried the SAME archived source Document id.
    for (const call of intakeEvidence.mock.calls) {
      expect((call[2] as { sourceDocumentId?: string | null }).sourceDocumentId).toBe("doc1");
    }
  });

  it("a zero-yield needs-review card REUSES the pre-archived Document (no second upload)", async () => {
    // Intent-positive zero-yield: the email is archived ONCE on the success path, then the
    // needs-review card reuses that Document id — surfaceNeedsReview must NOT upload again.
    const raw = rfc822({
      from: "pay@manheim.com",
      subject: "Remittance advice",
      text: "garbled unparseable body",
    });
    intakeEvidence.mockResolvedValue({ parsed: 0, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });
    const res = await processGmailMessage(
      "org1", raw, buildAllowlist(), [], { remaining: 2 },
      new Date("2026-08-19T12:00:00.000Z"), "gmail:connection:message-32",
      {
        gmailSource: {
          connectionId: "connection",
          messageId: "message-32",
          threadId: "thread-32",
        },
      }
    );
    expect(res.needsReview).toBe(true);
    // Exactly ONE upload + ONE Document across the whole email (archive), reused by the card.
    expect(uploadDocumentBytes).toHaveBeenCalledTimes(1);
    expect(createDocumentRow).toHaveBeenCalledTimes(1);
    // The card references the pre-archived Document id (not a freshly-minted second one).
    expect(state.cards).toHaveLength(1);
    expect(JSON.parse(state.cards[0].payload)).toMatchObject({
      documentId: "doc1",
      gmailConnectionId: "connection",
      gmailMessageId: "message-32",
      gmailThreadId: "thread-32",
    });
  });
});

// ─── second precision pass — the 80 cards that SURVIVED the first cleanup (prod 2026-07-10) ───

import { relevanceOf as relOf2 } from "./gmail-message-intake";
import { isStoredCardNoise as noise2 } from "./noise-classify";
import { simpleParser as parse2 } from "mailparser";

describe("isStoredCardNoise — prod survivors of the first cleanup, now judged correctly", () => {
  it("expires the ops/offer subjects that dodged the first blacklist", () => {
    expect(noise2({ from: "do-not-reply@centraldispatch.com", subject: "New Order Notification", tier: 2 })).toBe(true);
    expect(noise2({ from: "transport@acvauctions.com", subject: "ACV Transport Offer Update", tier: 1 })).toBe(true);
    expect(noise2({ from: "loads@sgtautotransport.com", subject: "Exclusive Load Offer for JKX LOGISTICS LLC - #9WY4YHW", tier: 2 })).toBe(true);
    expect(noise2({ from: "loadboard@superdispatch.com", subject: "Your load request is declined", tier: 2 })).toBe(true);
    expect(noise2({ from: "carriers@acvauctions.com", subject: "Complete Your ACV Transportation Loadboard Sign-In (ref #138349)", tier: 1 })).toBe(true);
    expect(noise2({ from: "Angel.Murray@coxautoinc.com", subject: "RATE QUOTE NEEDED: 2024 Chevrolet Express 3500", tier: 1 })).toBe(true);
    expect(noise2({ from: "noreply@ritchiebros.com", subject: "Your invoice is ready - Action required", tier: 2 })).toBe(true);
    expect(noise2({ from: "carrierdispatch@acertusdelivers.com", subject: "Re: MetroLoads Carrier Request - 17532633", tier: 1 })).toBe(true);
    expect(noise2({ from: "info@palmoves.com", subject: "Shipment available for pickup! PA x MA", tier: 2 })).toBe(true);
  });

  it("expires bank alerts even though they are intent-worded (outbound money, not evidence)", () => {
    expect(noise2({
      from: "onlinebanking@ealerts.bankofamerica.com",
      subject: "Zelle® payment of $456.00 to Julia Karagoski Cell has been sent",
      tier: 2,
    })).toBe(true);
  });

  it("expires a tier-2 card whose subject has not even the broad payment vocabulary", () => {
    expect(noise2({ from: "someone@unknownbroker.com", subject: "Re: pickup schedule", tier: 2 })).toBe(true);
    // …but the same subject on tier-1 stays (known payer, conservative).
    expect(noise2({ from: "billing@acertusdelivers.com", subject: "Re: pickup schedule", tier: 1 })).toBe(false);
  });

  it("KEEPS the genuine payment survivors", () => {
    expect(noise2({ from: "billing@acertusdelivers.com", subject: "17532633 - ACERTUS Peace of Mind Payment Confirmation", tier: 1 })).toBe(false);
    // precision-v2: a "your purchase is completed" subject is a PURCHASE RECEIPT (outbound
    // money) → NOISE now, even though it carries the broad payment word. Ritchie Bros drops.
    expect(noise2({ from: "noreply@ritchiebros.com", subject: "Payment confirmed - Your purchase is completed", tier: 2 })).toBe(true);
    expect(noise2({ from: "donotreply@triumphpay.com", subject: "JKX LOGISTICS LLC - Invoice Status at a Glance", tier: 1 })).toBe(false);
  });
});

describe("relevanceOf — PDF-on-noise-subject no longer counts as intent; CSV still does; bank alerts skip", () => {
  const allow2 = () => new Set(["acertusdelivers.com", "acvauctions.com", "manheim.com"]);

  it("a known-payer load offer WITH a ratecon PDF is log-only on zero yield", async () => {
    const raw = rfc822WithAttachment({
      from: "dispatch@acertusdelivers.com",
      subject: "ACERTUS order available from PLEASANTVILLE, NJ 08232 to GETZVILLE, NY 14068",
      body: "New order, see attached rate confirmation.",
      attachment: { contentType: "application/pdf", filename: "ratecon.pdf", content: "%PDF-1.4 fake" },
    });
    const r = relOf2(await parse2(raw), allow2());
    expect(r.tier).toBe(1);
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(false);
  });

  it("a known-payer PLAIN PDF on a NON-noise subject NO LONGER cards (precision-v2: only remit-NAMED PDFs)", async () => {
    // A generic "detail.pdf" is a ratecon/order sheet carrier just as often as a remittance —
    // precision-v2 removed the generic-PDF-on-non-noise-subject admission; only a remit-NAMED
    // PDF (voucher/VENDPYMT/remit…) cards now. So this logs, not cards, on zero yield.
    const raw = rfc822WithAttachment({
      from: "pay@manheim.com",
      subject: "JKX weekly detail",
      body: "attached",
      attachment: { contentType: "application/pdf", filename: "detail.pdf", content: "%PDF-1.4 fake" },
    });
    const r = relOf2(await parse2(raw), allow2());
    expect(r.tier).toBe(1);
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(false);
  });

  it("a known-payer REMIT-NAMED PDF cards even on an ops subject", async () => {
    const raw = rfc822WithAttachment({
      from: "pay@manheim.com",
      subject: "Status Update", // ops subject
      body: "attached",
      attachment: { contentType: "application/pdf", filename: "voucher.pdf", content: "%PDF-1.4 fake" },
    });
    const r = relOf2(await parse2(raw), allow2());
    expect(r.tier).toBe(1);
    expect(r.tier === 1 && r.cardOnZeroYield).toBe(true);
  });

  it("a bank-alert sender skips entirely, $-amount and payment words notwithstanding", async () => {
    const mail = await parse2(rfc822({
      from: "onlinebanking@ealerts.bankofamerica.com",
      subject: "Zelle® payment of $456.00 has been sent",
      text: "You sent $456.00.",
    }));
    expect(relOf2(mail, allow2()).tier).toBe("skip");
  });
});
