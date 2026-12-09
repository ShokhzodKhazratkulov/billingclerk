import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decryptGmailToken,
  encryptGmailToken,
} from "@/lib/gmail/token-crypto";

const savedKey = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
const CONTEXT = "org-a:google-sub-1:refresh";

beforeEach(() => {
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  else process.env.GMAIL_TOKEN_ENCRYPTION_KEY = savedKey;
});

describe("Gmail token envelopes", () => {
  it("round-trips without exposing plaintext and uses a fresh IV", () => {
    const first = encryptGmailToken("refresh-secret", CONTEXT);
    const second = encryptGmailToken("refresh-secret", CONTEXT);

    expect(first).not.toContain("refresh-secret");
    expect(first).not.toBe(second);
    expect(decryptGmailToken(first, CONTEXT)).toBe("refresh-secret");
    expect(decryptGmailToken(second, CONTEXT)).toBe("refresh-secret");
  });

  it("rejects a ciphertext moved to a different tenant or account context", () => {
    const envelope = encryptGmailToken("secret", CONTEXT);
    expect(() =>
      decryptGmailToken(envelope, "org-b:google-sub-1:refresh")
    ).toThrow();
    expect(() =>
      decryptGmailToken(envelope, "org-a:google-sub-2:refresh")
    ).toThrow();
  });

  it("rejects tampering and malformed envelopes", () => {
    const envelope = encryptGmailToken("secret", CONTEXT);
    const parts = envelope.split(".");
    parts[3] = `${parts[3]?.slice(0, -1)}${parts[3]?.endsWith("A") ? "B" : "A"}`;

    expect(() => decryptGmailToken(parts.join("."), CONTEXT)).toThrow();
    expect(() => decryptGmailToken("v1.bad", CONTEXT)).toThrow(
      "Invalid Gmail token envelope"
    );
  });

  it("requires exactly 32 key bytes and a non-empty encryption context", () => {
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(31).toString("base64");
    expect(() => encryptGmailToken("secret", CONTEXT)).toThrow(
      "exactly 32 bytes"
    );

    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32).toString("base64");
    expect(() => encryptGmailToken("secret", "")).toThrow(
      "context is required"
    );
  });
});
