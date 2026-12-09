import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Blob extraction and document-candidate filtering at the connected Gmail API boundary. */

import {
  state,
  fakeTx,
  isNoiseSenderPure,
  resetHarnessState,
  setDefaultEnv,
  restoreEnv,
  rfc822,
  intakeEvidence,
  intakeDrafts,
  agentIntakeEmail,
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
vi.mock("@/lib/recon-agent/agent-intake", () => ({
  isReconAgentEnabled: () => Boolean(process.env.RECON_AGENT_ENABLED?.trim()),
  agentIntakeEmail: (...args: unknown[]) => agentIntakeEmail(...args),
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
  buildAllowlist,
  extractBlobs,
  isOcrWorthyImage,
  processGmailMessage,
} from "./gmail-message-intake";
import { simpleParser } from "mailparser";
import type { Attachment } from "mailparser";

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  resetHarnessState();
  savedEnv = setDefaultEnv();
});

afterEach(() => {
  restoreEnv(savedEnv);
});

describe("extractBlobs — body + PDF attachments", () => {
  it("returns the plain-text body as one LABELED blob (origin body)", async () => {
    const mail = await simpleParser(rfc822({ from: "a@b.com", subject: "x", text: "line one\nline two" }));
    const { blobs, visionCandidates } = await extractBlobs(mail);
    expect(blobs).toEqual([{ text: "line one\nline two", origin: "body" }]);
    expect(visionCandidates).toEqual([]);
  });

  it("falls back to the HTML body (html-to-text) when no text/plain — origin body", async () => {
    const mail = await simpleParser(rfc822({ from: "a@b.com", subject: "x", html: "<p>Order 123</p>" }));
    const { blobs } = await extractBlobs(mail);
    expect(blobs.length).toBe(1);
    expect(blobs[0].text).toContain("Order 123");
    expect(blobs[0].origin).toBe("body");
  });

  it("decodes a text/csv attachment (the Cox remittance carrier) as a blob", async () => {
    const csv = "Order ID,Amount,Date\n10575115856,300.00,2026-08-22";
    const boundary = "CSVB";
    const raw = Buffer.from(
      [
        `From: pay@manheim.com`,
        `Subject: remittance`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: text/plain`,
        ``,
        `See attached.`,
        `--${boundary}`,
        `Content-Type: text/csv; charset=utf-8; name="remit.csv"`,
        `Content-Disposition: attachment; filename="remit.csv"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from(csv, "utf-8").toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    const { blobs } = await extractBlobs(await simpleParser(raw));
    // body blob (origin "body") + the decoded CSV blob (origin "attachment").
    expect(blobs).toHaveLength(2);
    expect(blobs.some((b) => b.text.includes("10575115856") && b.text.includes("300.00"))).toBe(true);
    // The CSV blob is labeled "attachment" (drives method "email-attachment"); the body "body".
    const csvBlob = blobs.find((b) => b.text.includes("10575115856"));
    expect(csvBlob?.origin).toBe("attachment");
    expect(blobs.find((b) => b.text.includes("See attached"))?.origin).toBe("body");
  });

  it("decodes a .csv attachment even when the declared MIME is wrong (octet-stream)", async () => {
    const csv = "Order ID,Amount\n10575115856,300.00";
    const boundary = "CSVWRONG";
    const raw = Buffer.from(
      [
        `From: pay@manheim.com`,
        `Subject: remittance`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: application/octet-stream; name="remit.csv"`,
        `Content-Disposition: attachment; filename="remit.csv"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from(csv, "utf-8").toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    const { blobs } = await extractBlobs(await simpleParser(raw));
    // No body part → just the CSV blob (filename won over the wrong MIME); origin "attachment".
    expect(blobs).toHaveLength(1);
    expect(blobs[0].text).toContain("10575115856");
    expect(blobs[0].origin).toBe("attachment");
  });

  it("a scanned PDF (empty text layer) contributes NO text blob but IS a VISION candidate (PR-6)", async () => {
    const boundary = "PDFEMPTY";
    const raw = Buffer.from(
      [
        `From: pay@syngin.com`,
        `Subject: voucher`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: application/pdf`,
        `Content-Disposition: attachment; filename="scan.pdf"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from("scanned-image-bytes").toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    readPdfText.mockResolvedValue(""); // empty text layer (image-only PDF)
    const { blobs, visionCandidates } = await extractBlobs(await simpleParser(raw));
    expect(blobs).toEqual([]); // no body, no PDF text → zero TEXT blobs, no throw
    expect(readPdfText).toHaveBeenCalledTimes(1);
    // PR-6: the scanned PDF is a vision candidate (bytes + mime carried for the vision pass).
    expect(visionCandidates).toHaveLength(1);
    expect(visionCandidates[0].mime).toBe("application/pdf");
    expect(visionCandidates[0].filename).toBe("scan.pdf");
    expect(Buffer.isBuffer(visionCandidates[0].bytes)).toBe(true);
  });

  it("a PDF WITH a text layer is a text blob, NOT a vision candidate (no vision spend)", async () => {
    const boundary = "PDFTEXT";
    const raw = Buffer.from(
      [
        `From: pay@syngin.com`,
        `Subject: voucher`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: application/pdf`,
        `Content-Disposition: attachment; filename="voucher.pdf"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from("pdf-bytes").toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    readPdfText.mockResolvedValue("VENDPYMT 0098231 $1,200.00"); // a real digital text layer
    const { blobs, visionCandidates } = await extractBlobs(await simpleParser(raw));
    expect(blobs).toHaveLength(1);
    expect(blobs[0].origin).toBe("attachment");
    expect(visionCandidates).toEqual([]); // text layer present → no vision candidate
  });

  it("a PNG image attachment is a VISION candidate, contributes NO text blob (PR-6)", async () => {
    const boundary = "PNGB";
    // PR-8: a REAL payment screenshot is a proper disposition=attachment with a filename and is
    // ≥15KB (the candidate-filter floor); a signature logo would be cid-inline / sub-15KB.
    const pngBytes = Buffer.alloc(20 * 1024, 0x41);
    const raw = Buffer.from(
      [
        `From: someone@broker.com`,
        `Subject: payment screenshot`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: image/png; name="paid.png"`,
        `Content-Disposition: attachment; filename="paid.png"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        pngBytes.toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    const { blobs, visionCandidates } = await extractBlobs(await simpleParser(raw));
    expect(blobs).toEqual([]); // an image has no text
    expect(visionCandidates).toHaveLength(1);
    expect(visionCandidates[0].mime).toBe("image/png");
    expect(visionCandidates[0].filename).toBe("paid.png");
  });

  it("an XLSX spreadsheet attachment → CSV-shaped TEXT blob (NOT vision) — PR-6", async () => {
    // Build a real .xlsx workbook with a remittance-shaped sheet.
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Order ID", "Amount", "Payment Date"],
      ["10575115856", "300.00", "2026-08-22"],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const xlsxBuf: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const boundary = "XLSXB";
    const raw = Buffer.from(
      [
        `From: pay@manheim.com`,
        `Subject: remittance`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="remit.xlsx"`,
        `Content-Disposition: attachment; filename="remit.xlsx"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        xlsxBuf.toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    const { blobs, visionCandidates } = await extractBlobs(await simpleParser(raw));
    expect(visionCandidates).toEqual([]); // a spreadsheet is TEXT, never vision
    const xlsxBlob = blobs.find((b) => b.text.includes("10575115856"));
    expect(xlsxBlob).toBeDefined();
    expect(xlsxBlob?.origin).toBe("attachment");
    expect(xlsxBlob?.text).toContain("300.00"); // CSV-shaped so the verbatim guard can ground it
    expect(xlsxBlob?.text).toContain("Order ID"); // header row preserved for cox-csv recognition
  });
});

describe("reasoning-agent document completeness", () => {
  it("a transcribed attachment the adapters PARSE books normally — no review card, agent not consulted (C-48)", async () => {
    process.env.RECON_AGENT_ENABLED = "1";
    const boundary = "AGENTSCAN";
    const raw = Buffer.from(
      [
        "From: pay@syngin.com",
        "Subject: Information enclosed",
        "MIME-Version: 1.0",
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Please see the attached image.",
        `--${boundary}`,
        "Content-Type: image/png",
        'Content-Disposition: attachment; filename="confirmation.png"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.alloc(16 * 1024, 53).toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf8"
    );
    readAttachmentDocument.mockResolvedValue({
      text: "Payment confirmation for load 575112",
      incomplete: false,
      provenance: {
        provider: "openrouter",
        model: "google/gemini-3-flash-preview",
        requestId: "gen-agent-document-test",
        promptTokens: 101,
        completionTokens: 22,
      },
    });
    const result = await processGmailMessage(
      "org1",
      raw,
      buildAllowlist(),
      [],
      { remaining: 2 },
      new Date("2026-08-19T12:00:00.000Z"),
      "gmail:connection:test-message"
    );

    // C-48 law: the adapters run over the TRANSCRIPTION first. Here they comprehend it
    // (default intake mock parses one row), so the email books through the deterministic
    // path — the one-row judge is never asked, and no needs-review receipt fires (the
    // amountUnverified cap already rides every AI-transcribed row via rawExtractForce).
    expect(readAttachmentDocument).toHaveBeenCalledTimes(1);
    expect(agentIntakeEmail).not.toHaveBeenCalled();
    expect(result).toMatchObject({ parsed: 2, needsReview: false });
    expect(state.cards).toHaveLength(0);
  });
});

// ── PR-8 OCR CANDIDATE-FILTER (size floor FIRST — skeptic B1 fix) ─────────────────────
describe("isOcrWorthyImage — size-floor-first filter (logos skipped, inline screenshots KEPT)", () => {
  /** A minimal Attachment for the pure filter. Defaults to a REAL 20KB attachment; overrides
   *  flip it to a logo/pixel or inline-pasted shape. */
  function att(over: Partial<Attachment> = {}): Attachment {
    return {
      contentType: "image/png",
      contentDisposition: "attachment",
      filename: "receipt.png",
      content: Buffer.alloc(20 * 1024),
      related: false,
      ...over,
    } as Attachment;
  }

  it("a proper disposition=attachment image ≥15KB with a filename is KEPT", () => {
    expect(isOcrWorthyImage(att())).toBe(true);
  });
  // COLLECTION-FIRST REGRESSION GUARDS (skeptic B1): Gmail encodes an inline-PASTED payment
  // screenshot with the SAME flags as a signature logo (inline + cid + related, often no
  // filename). SIZE decides — a large image is KEPT no matter how it was encoded.
  it("a LARGE (≥15KB) cid-inline no-filename image (an inline-pasted screenshot) is KEPT", () => {
    expect(
      isOcrWorthyImage(
        att({ cid: "ii_abc123@mail.gmail.com", contentDisposition: "inline", related: true, filename: undefined })
      )
    ).toBe(true);
  });
  it("a LARGE inline image WITH a filename is KEPT (inline alone never skips)", () => {
    expect(isOcrWorthyImage(att({ contentDisposition: "inline" }))).toBe(true);
  });
  it("a LARGE multipart/related part (related=true) is KEPT", () => {
    expect(isOcrWorthyImage(att({ related: true }))).toBe(true);
  });
  it("a LARGE no-filename image is KEPT (filename absence never skips above the floor)", () => {
    expect(isOcrWorthyImage(att({ filename: undefined }))).toBe(true);
    expect(isOcrWorthyImage(att({ filename: "  " }))).toBe(true);
  });
  // THE FLOOR: below 15KB is the logo/pixel class — skipped whatever the flags say.
  it("a tiny image (<15KB — a logo/pixel) is SKIPPED, even as a proper named attachment", () => {
    expect(isOcrWorthyImage(att({ content: Buffer.alloc(5 * 1024) }))).toBe(false);
    expect(isOcrWorthyImage(att({ content: Buffer.alloc(15 * 1024 - 1) }))).toBe(false);
  });
  it("a tiny cid-inline logo (the 2–5KB signature-art class) is SKIPPED", () => {
    expect(
      isOcrWorthyImage(
        att({ cid: "logo@x", contentDisposition: "inline", related: true, filename: undefined, content: Buffer.alloc(2048) })
      )
    ).toBe(false);
  });
  it("exactly 15KB is KEPT (floor is inclusive)", () => {
    expect(isOcrWorthyImage(att({ content: Buffer.alloc(15 * 1024) }))).toBe(true);
  });
});

describe("extractBlobs — PR-8 candidate filter (small PDF kept, tiny cid image dropped)", () => {
  it("a small scanned PDF (no text layer) IS a vision candidate — PDFs are exempt from the image size floor", async () => {
    const boundary = "PDFB";
    const raw = Buffer.from(
      [
        `From: pay@syngin.com`,
        `Subject: receipt`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: application/pdf`,
        `Content-Disposition: attachment; filename="tiny.pdf"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from("small-pdf").toString("base64"), // well under 15KB
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    readPdfText.mockResolvedValue(""); // empty text layer → scanned
    const mail = await simpleParser(raw);
    const { visionCandidates } = await extractBlobs(mail);
    expect(visionCandidates).toHaveLength(1); // the small PDF is kept (no image size floor)
    expect(visionCandidates[0].mime).toBe("application/pdf");
  });

  it("a TINY cid-inline logo image is NOT a vision candidate (below the size floor)", async () => {
    const boundary = "IMGB";
    const raw = Buffer.from(
      [
        `From: pay@readylogistics.com`,
        `Subject: thanks`,
        `MIME-Version: 1.0`,
        `Content-Type: multipart/related; boundary="${boundary}"`,
        ``,
        `--${boundary}`,
        `Content-Type: text/plain`,
        ``,
        `See our logo below.`,
        `--${boundary}`,
        `Content-Type: image/png`,
        `Content-Disposition: inline`,
        `Content-ID: <logo@ready>`,
        `Content-Transfer-Encoding: base64`,
        ``,
        Buffer.from("tiny-logo-bytes").toString("base64"),
        `--${boundary}--`,
      ].join("\r\n"),
      "utf-8"
    );
    const mail = await simpleParser(raw);
    const { visionCandidates } = await extractBlobs(mail);
    expect(visionCandidates).toHaveLength(0); // the inline cid logo is filtered out
  });
});
