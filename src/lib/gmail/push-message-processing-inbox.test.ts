import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectionFindFirst: vi.fn(),
  gmailFetch: vi.fn(),
  readProgress: vi.fn(),
  ensureLabels: vi.fn(),
  classify: vi.fn(),
  drainRecon: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { findFirst: typeof mocks.connectionFindFirst };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      gmailConnection: { findFirst: mocks.connectionFindFirst },
    });
  },
}));
vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/gmail/classification-progress", () => ({
  readGmailClassificationProgress: (...args: unknown[]) =>
    mocks.readProgress(...args),
}));
vi.mock("@/lib/gmail/labels", () => ({
  ensureGmailCategoryLabels: (...args: unknown[]) =>
    mocks.ensureLabels(...args),
}));
vi.mock("@/lib/gmail/sync", () => ({
  classifyGmailMessageRef: (...args: unknown[]) => mocks.classify(...args),
}));
vi.mock("@/lib/gmail/recon-bridge", () => ({
  drainGmailReconBridge: (...args: unknown[]) => mocks.drainRecon(...args),
}));

import { processGmailMessageRefs } from "@/lib/gmail/push-message-processing";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connectionFindFirst.mockResolvedValue({
    intakeMode: "AllExcept",
    intakeLabelIds: [],
    settingsVersion: 1,
  });
  mocks.readProgress.mockResolvedValue({
    terminalOutcomes: new Map(),
    pendingIds: new Set(),
    threadMismatchIds: new Set(),
  });
  mocks.ensureLabels.mockResolvedValue(new Map());
  mocks.classify.mockResolvedValue({
    outcome: "classified",
    terminal: true,
  });
  mocks.drainRecon.mockResolvedValue(undefined);
});

describe("Gmail inbox processing fast path", () => {
  it("does zero per-message label reads for the default policy", async () => {
    await expect(
      processGmailMessageRefs({
        orgId: "org-a",
        connectionId: "conn-a",
        historyId: "101",
        messages: [{ id: "message-a", threadId: "thread-a" }],
        knownInbox: true,
      })
    ).resolves.toEqual({
      classified: 1,
      review: 0,
      skipped: 0,
      failed: 0,
    });

    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.classify).toHaveBeenCalledWith(
      expect.objectContaining({
        message: {
          id: "message-a",
          threadId: "thread-a",
          labelIds: ["INBOX"],
        },
        policy: { mode: "AllExcept", labelIds: [] },
      })
    );
  });
});
