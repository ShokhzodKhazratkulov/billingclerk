import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Where advisory AI sits in the connected Gmail API message pipeline.
 *
 * AI makes at most one advisory suggestion per email. While it ran INSTEAD of deterministic readers, every batch remittance
 * lost its other rows and every attachment-borne remittance was invisible — 47 already-paid
 * invoices ($23,700) sat open in the live book. These tests pin the order that fixes it:
 * adapters first over every blob, the agent ONLY where they comprehend nothing.
 *
 * The OAuth bridge supplies each raw message to the function under test.
 */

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
  readAttachmentDocument,
  readPdfText,
  uploadDocumentBytes,
  createDocumentRow,
} from "./gmail-message-intake.test-harness";

const agentIntakeEmail = vi.fn();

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
  // The real flag reader (same one-line rule as agent-intake.ts) so a test toggles the env var.
  isReconAgentEnabled: () => Boolean(process.env.RECON_AGENT_ENABLED?.trim()),
  agentIntakeEmail: (o: string, m: unknown, d: string | null, opts?: unknown) => agentIntakeEmail(o, m, d, opts),
  AgentIntakeUnavailableError: class extends Error {},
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
  processGmailMessage,
} from "./gmail-message-intake";

let savedEnv: Record<string, string | undefined>;

/** A Syngin batch remittance: SIX loads in one email — the shape the agent can only ever
 *  half-read, and the whole reason the adapters must go first. */
const BATCH_REMITTANCE = rfc822({
  from: "accounting@syngin.com",
  subject: "Payment Notification From Syngin Technology LLC",
  text: [
    "ACH REMITTANCE ADVICE  VENDPYMT191114  Payment Amount $3,800.00",
    "08/12/2026 10399217 $600.00",
    "08/12/2026 10399223 $600.00",
    "08/12/2026 10401877 $600.00",
    "08/12/2026 10401879 $600.00",
    "08/12/2026 10402956 $600.00",
    "08/12/2026 10402197 $800.00",
  ].join("\n"),
});

beforeEach(() => {
  resetHarnessState();
  savedEnv = setDefaultEnv();
  agentIntakeEmail.mockReset();
  delete process.env.RECON_AGENT_ENABLED;
});

afterEach(() => {
  restoreEnv(savedEnv);
  delete process.env.RECON_AGENT_ENABLED;
});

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

describe("processGmailMessage — AI is the fallback, not the front door", () => {
  it("flag ON + the adapters comprehend the email → the agent is NEVER called", async () => {
    process.env.RECON_AGENT_ENABLED = "1";
    // The deterministic path parsed the batch (six rows, one call per blob).
    intakeEvidence.mockResolvedValue({ parsed: 6, matched: 6, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });

    const res = await processRaw(BATCH_REMITTANCE, "message-61");

    expect(intakeEvidence).toHaveBeenCalled();
    expect(agentIntakeEmail).not.toHaveBeenCalled();
    expect(res.tier).toBe(1);
    expect(res.needsReview).toBe(false);
    expect(state.cards).toHaveLength(0);
  });

  it("flag ON + the readers comprehend NOTHING → an AI suggestion becomes a source-linked review card", async () => {
    process.env.RECON_AGENT_ENABLED = "1";
    const raw = rfc822({
      from: "ap@newpayer.com",
      subject: "Remittance advice",
      text: "We have paid your invoice, $500.00 sent today.",
    });
    intakeEvidence.mockResolvedValue({ parsed: 0, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });
    agentIntakeEmail.mockResolvedValue({
      status: "processed",
      reviewRecommended: true,
      reason: "AI suggests Billing record 9001. Confirm it against the original email.",
      matchedLoadNumber: "9001",
    });

    const res = await processRaw(raw, "message-62");

    expect(agentIntakeEmail).toHaveBeenCalledTimes(1);
    expect(res.needsReview).toBe(true);
    expect(state.cards).toHaveLength(1);
    expect(state.cards[0]?.reasoning).toContain("original email");
    const opts = agentIntakeEmail.mock.calls[0][3] as Record<string, unknown>;
    expect(opts).not.toHaveProperty("rawExtractStamp");
  });

  it("flag ON + the agent finds no payment either → the existing zero-yield law still applies", async () => {
    process.env.RECON_AGENT_ENABLED = "1";
    const raw = rfc822({
      from: "ap@newpayer.com",
      subject: "Remittance advice",
      text: "Payment of $500.00 is attached.",
    });
    intakeEvidence.mockResolvedValue({ parsed: 0, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });
    agentIntakeEmail.mockResolvedValue({ status: "processed", reviewRecommended: false, reason: "Not a payment" });

    const res = await processRaw(raw, "message-63");

    expect(agentIntakeEmail).toHaveBeenCalledTimes(1);
    // Intent-positive zero-yield → the collection-first needs-review card, exactly as before.
    expect(res.needsReview).toBe(true);
    expect(state.cards).toHaveLength(1);
  });

  it("flag OFF → the agent is never consulted, on a parsed email or a zero-yield one", async () => {
    intakeEvidence.mockResolvedValue({ parsed: 0, matched: 0, cards: 0, deduped: 0, usedLlmFallback: false, rows: [] });

    await processRaw(BATCH_REMITTANCE, "message-64");
    await processRaw(
      rfc822({
        from: "ap@newpayer.com",
        subject: "Remittance advice",
        text: "Payment of $500.00 is attached.",
      }),
      "message-65"
    );

    expect(agentIntakeEmail).not.toHaveBeenCalled();
  });
});
