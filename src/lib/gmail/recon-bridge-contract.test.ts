import { describe, expect, it } from "vitest";
import {
  decodeGmailRawMessage,
  MAX_GMAIL_RECON_RAW_MESSAGE_BYTES,
  MAX_GMAIL_RECON_RAW_MESSAGE_ENCODED_CHARS,
} from "@/lib/gmail/recon-bridge-contract";

describe("Gmail Recon raw-message contract", () => {
  it("pins encoded and decoded MIME limits", () => {
    expect(MAX_GMAIL_RECON_RAW_MESSAGE_BYTES).toBe(30 * 1024 * 1024);
    expect(MAX_GMAIL_RECON_RAW_MESSAGE_ENCODED_CHARS).toBe(
      Math.ceil((MAX_GMAIL_RECON_RAW_MESSAGE_BYTES * 4) / 3) + 4
    );
  });

  it("rejects missing and identity-mismatched provider envelopes", () => {
    const expected = { id: "message-1", threadId: "thread-1" };
    expect(() =>
      decodeGmailRawMessage(
        { id: expected.id, threadId: expected.threadId, raw: undefined },
        expected
      )
    ).toThrow(/missing|limit/i);
    expect(() =>
      decodeGmailRawMessage(
        {
          id: expected.id,
          threadId: "different-thread",
          raw: Buffer.from("Payment").toString("base64url"),
        },
        expected
      )
    ).toThrow(/identity/i);
  });
});
