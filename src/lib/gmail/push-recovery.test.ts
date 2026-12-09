import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  gmailFetch: vi.fn(),
  processRefs: vi.fn(),
  recover: vi.fn(),
  advance: vi.fn(),
}));

vi.mock("@/lib/gmail/push-connection", () => ({
  resolveGmailPushConnection: (...args: unknown[]) => mocks.resolve(...args),
}));
vi.mock("@/lib/gmail/client", () => {
  class GmailConnectionError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = "GmailConnectionError";
    }
  }
  return {
    gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
    GmailConnectionError,
  };
});
vi.mock("@/lib/gmail/push-message-processing", () => ({
  MAX_GMAIL_CLASSIFICATIONS_PER_PUSH: 3,
  processGmailMessageRefs: (...args: unknown[]) => mocks.processRefs(...args),
}));
vi.mock("@/lib/gmail/stale-recovery", () => ({
  recoverGmailStaleHistory: (...args: unknown[]) => mocks.recover(...args),
}));
vi.mock("@/lib/gmail/sync", () => ({
  advanceGmailHistoryCursor: (...args: unknown[]) => mocks.advance(...args),
}));

import { GmailConnectionError } from "@/lib/gmail/client";
import { processGmailPushNotification } from "@/lib/gmail/push";

function resolvedConnection(historyId: string | null) {
  return {
    orgId: "org-a",
    connectionId: "conn-a",
    historyId,
  };
}

function recoveryResult(
  startHistoryId: string | null,
  historyId: string
) {
  return {
    status: "recovered",
    orgId: "org-a",
    connectionId: "conn-a",
    startHistoryId,
    historyId,
    pages: 1,
    refs: 1,
    classified: 0,
    review: 0,
    skipped: 1,
    failed: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue(resolvedConnection("100"));
  mocks.gmailFetch.mockResolvedValue({ history: [] });
  mocks.processRefs.mockResolvedValue({
    classified: 0,
    review: 0,
    skipped: 0,
    failed: 0,
  });
  mocks.recover.mockResolvedValue(recoveryResult("100", "101"));
  mocks.advance.mockResolvedValue("advanced");
});

describe("Gmail push cursor conflicts and stale recovery", () => {
  it("acknowledges an out-of-order CAS winner but retries a behind conflict", async () => {
    mocks.advance.mockResolvedValueOnce("already-current");
    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).resolves.toMatchObject({ status: "noop" });

    mocks.advance.mockResolvedValueOnce("conflict");
    await expect(
      processGmailPushNotification("dispatch@test.example", "102")
    ).rejects.toMatchObject({ code: "cursor_conflict" });
  });

  it("delegates a missing cursor to durable full-INBOX recovery", async () => {
    mocks.resolve.mockResolvedValueOnce(resolvedConnection(null));
    mocks.recover.mockResolvedValueOnce({
      ...recoveryResult(null, "500"),
      pages: 2,
      refs: 3,
      classified: 2,
    });

    await expect(
      processGmailPushNotification("dispatch@test.example", "500")
    ).resolves.toMatchObject({
      status: "recovered",
      startHistoryId: null,
      historyId: "500",
      classified: 2,
    });
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.recover).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      sourceHistoryId: null,
      targetHistoryId: "500",
    });
  });

  it("delegates a provider-expired cursor to durable full-INBOX recovery", async () => {
    mocks.resolve.mockResolvedValueOnce(resolvedConnection("500"));
    mocks.gmailFetch.mockRejectedValueOnce(
      new GmailConnectionError(
        "Gmail API request failed (404)",
        "google_error"
      )
    );
    mocks.recover.mockResolvedValueOnce(recoveryResult("500", "600"));

    await expect(
      processGmailPushNotification("dispatch@test.example", "600")
    ).resolves.toMatchObject({
      status: "recovered",
      startHistoryId: "500",
      historyId: "600",
    });
    expect(mocks.recover).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      sourceHistoryId: "500",
      targetHistoryId: "600",
    });
  });

  it("keeps a stale cursor when durable recovery remains incomplete", async () => {
    mocks.gmailFetch.mockRejectedValueOnce(
      new GmailConnectionError(
        "Gmail API request failed (404)",
        "google_error"
      )
    );
    mocks.recover.mockRejectedValueOnce(
      new Error("stale_history_recovery_incomplete")
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "200")
    ).rejects.toThrow("stale_history_recovery_incomplete");
    expect(mocks.advance).not.toHaveBeenCalled();
  });
});
