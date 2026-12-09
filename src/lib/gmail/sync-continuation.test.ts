import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decodeGmailSyncContinuation,
  encodeGmailSyncContinuation,
} from "@/lib/gmail/sync-continuation";

const savedKey = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
const binding = {
  orgId: "org-a",
  connectionId: "connection-a",
  from: "2026-07-01",
  to: "2026-07-19",
};

beforeEach(() => {
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString(
    "base64"
  );
});

afterEach(() => {
  if (savedKey === undefined) {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  } else {
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = savedKey;
  }
});

describe("Gmail manual-sync continuation", () => {
  it("round-trips an opaque provider/mid-page cursor bound to the request", () => {
    const token = encodeGmailSyncContinuation(binding, {
      pageToken: "provider-page-11",
      afterMessageId: "message-509",
    });

    expect(token).not.toContain("provider-page-11");
    expect(token).not.toContain("message-509");
    expect(decodeGmailSyncContinuation(token, binding)).toEqual({
      pageToken: "provider-page-11",
      afterMessageId: "message-509",
    });
  });

  it("rejects tampering and cross-range/connection/tenant replay", () => {
    const token = encodeGmailSyncContinuation(binding, {
      pageToken: "provider-page-2",
      afterMessageId: null,
    });
    const parts = token.split(".");
    parts[3] = `${parts[3][0] === "A" ? "B" : "A"}${parts[3].slice(1)}`;

    for (const [candidate, expected] of [
      [parts.join("."), binding],
      [token, { ...binding, orgId: "org-b" }],
      [token, { ...binding, connectionId: "connection-b" }],
      [token, { ...binding, from: "2026-07-02" }],
      [token, { ...binding, to: undefined }],
    ] as const) {
      expect(() =>
        decodeGmailSyncContinuation(candidate, expected)
      ).toThrow("Invalid Gmail sync continuation");
    }
  });
});
