import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDocumentRow,
  fakeTx,
  intakeDrafts,
  intakeEvidence,
  isNoiseSenderPure,
  readAttachmentDocument,
  readPdfText,
  resetHarnessState,
  restoreEnv,
  setDefaultEnv,
  state,
  uploadDocumentBytes,
} from "./gmail-message-intake.test-harness";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/gmail/document-source", () => ({
  recordConnectedGmailDocument: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/recon-agent/intake", () => ({
  intakeEvidence: (orgId: string, text: string, opts?: unknown) => intakeEvidence(orgId, text, opts),
}));
vi.mock("@/lib/recon-agent/intake-drafts", () => ({
  intakeDrafts: (orgId: string, drafts: unknown, opts?: unknown) => intakeDrafts(orgId, drafts, opts),
  AMOUNT_UNVERIFIED_KEY: "amountUnverified",
}));
vi.mock("@/lib/recon-agent/ocr-extract", () => ({
  readAttachmentDocument: (bytes: Buffer, mime: string) => readAttachmentDocument(bytes, mime),
}));
vi.mock("@/lib/recon-agent/config", () => ({
  getReconNoiseSenders: async () => state.noiseSenders,
  isNoiseSender: isNoiseSenderPure,
}));
vi.mock("@/lib/verification/read-pdf-text", () => ({
  readPdfText: (bytes: Buffer) => readPdfText(bytes),
}));
vi.mock("@/lib/documents", () => ({
  uploadDocumentBytes: (bytes: Buffer, opts: unknown) => uploadDocumentBytes(bytes, opts),
  createDocumentRow: (tx: unknown, input: unknown) => createDocumentRow(tx, input),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));
import {
  buildAllowlist,
  processGmailMessage,
} from "./gmail-message-intake";

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  resetHarnessState();
  savedEnv = setDefaultEnv();
});

afterEach(() => restoreEnv(savedEnv));

function digitalPdfEmail() {
  const boundary = "DIGITALPDF";
  return Buffer.from([
      "From: pay@syngin.com",
      "Subject: Information enclosed",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Please see the attached report.",
      `--${boundary}`,
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="report.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("digital-pdf-bytes").toString("base64"),
      `--${boundary}--`,
    ].join("\r\n"), "utf-8");
}

function bodyEmail() {
  return Buffer.from([
      "From: pay@syngin.com",
      "Subject: Payment sent",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Paid references 575112 and 575113. Amounts are listed below.",
    ].join("\r\n"), "utf-8");
}

async function processRaw(raw: Buffer, id: string) {
  return processGmailMessage(
    "org1",
    raw,
    buildAllowlist(),
    [],
    { remaining: 2 },
    new Date("2026-08-19T12:00:00.000Z"),
    `gmail:connection:${id}`
  );
}

describe("Gmail readable digital attachment receipts", () => {
  it("surfaces a partial body extraction even when one sibling row succeeded", async () => {
    intakeEvidence.mockResolvedValue({
      parsed: 1,
      matched: 0,
      cards: 0,
      deduped: 0,
      usedLlmFallback: true,
      aiFallbackDeferred: false,
      aiFallbackUnavailable: true,
      rows: [],
    });

    const result = await processRaw(bodyEmail(), "message-52");

    expect(result.tier).toBe(1);
    expect(result.needsReview).toBe(true);
    expect(state.cards[0].reasoning).toContain(
      "email body could not be completely processed"
    );
    expect(JSON.parse(state.cards[0].payload)).toMatchObject({
      intentFromAttachment: false,
      incompleteExtraction: true,
    });
  });

  it("surfaces a PDF when the shared AI deadline defers its fallback", async () => {
    readPdfText.mockResolvedValue("Unfamiliar remittance layout from the attached report");
    intakeEvidence.mockImplementation(async (_orgId: string, text: string) => ({
      parsed: 0,
      matched: 0,
      cards: 0,
      deduped: 0,
      usedLlmFallback: false,
      aiFallbackDeferred: text.includes("Unfamiliar remittance layout"),
      aiFallbackUnavailable: false,
      rows: [],
    }));

    const result = await processRaw(digitalPdfEmail(), "message-53");

    expect(readAttachmentDocument).not.toHaveBeenCalled();
    expect(result.needsReview).toBe(true);
    expect(state.cards[0].reasoning).toContain("could not be completely processed by AI extraction");
  });

  it("surfaces a PDF when the configured provider is unavailable", async () => {
    readPdfText.mockResolvedValue("Unfamiliar remittance layout from the attached report");
    intakeEvidence.mockImplementation(async (_orgId: string, text: string) => ({
      parsed: 0,
      matched: 0,
      cards: 0,
      deduped: 0,
      usedLlmFallback: false,
      aiFallbackDeferred: false,
      aiFallbackUnavailable: text.includes("Unfamiliar remittance layout"),
      rows: [],
    }));

    const result = await processRaw(digitalPdfEmail(), "message-54");

    expect(result.needsReview).toBe(true);
    expect(JSON.parse(state.cards[0].payload)).toMatchObject({
      intentFromAttachment: true,
      strongAttachmentSignal: false,
      unreadDocument: false,
    });
  });

  it("surfaces a PDF when a completed fallback returns zero rows", async () => {
    readPdfText.mockResolvedValue("Unfamiliar remittance layout from the attached report");
    intakeEvidence.mockResolvedValue({
      parsed: 0,
      matched: 0,
      cards: 0,
      deduped: 0,
      usedLlmFallback: true,
      aiFallbackDeferred: false,
      aiFallbackUnavailable: false,
      rows: [],
    });

    const result = await processRaw(digitalPdfEmail(), "message-55");

    expect(readAttachmentDocument).not.toHaveBeenCalled();
    expect(result.needsReview).toBe(true);
    expect(state.cards[0].reasoning).toContain("were read but yielded no remittance line");
    expect(JSON.parse(state.cards[0].payload)).toMatchObject({
      intentFromAttachment: true,
      strongAttachmentSignal: false,
      unreadDocument: false,
    });
  });
});
