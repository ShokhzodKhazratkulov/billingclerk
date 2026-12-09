import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  partition: vi.fn(),
  readProgress: vi.fn(),
  ensureLabels: vi.fn(),
  classify: vi.fn(),
  drainRecon: vi.fn(),
}));

vi.mock("@/lib/gmail/intake-policy", () => ({
  partitionGmailMessageRefsByIntake: (...args: unknown[]) =>
    mocks.partition(...args),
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
  mocks.readProgress.mockResolvedValue({
    terminalOutcomes: new Map(),
    pendingIds: new Set(),
    threadMismatchIds: new Set(),
  });
});

describe("Gmail push intake enforcement", () => {
  it("makes excluded references terminal without AI labels or Recon intake", async () => {
    const promotion = {
      id: "promotion",
      threadId: "promotion-thread",
      labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
    };
    mocks.partition.mockResolvedValue({
      accepted: [],
      excluded: [promotion],
      policy: {
        mode: "AllExcept",
        labelIds: ["CATEGORY_PROMOTIONS"],
      },
    });

    await expect(
      processGmailMessageRefs({
        orgId: "org-a",
        connectionId: "conn-a",
        historyId: "101",
        messages: [promotion],
        knownInbox: true,
      })
    ).resolves.toEqual({
      classified: 0,
      review: 0,
      skipped: 1,
      failed: 0,
    });
    expect(mocks.readProgress).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [],
    });
    expect(mocks.partition).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [promotion],
      knownInbox: true,
    });
    expect(mocks.ensureLabels).not.toHaveBeenCalled();
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.drainRecon).not.toHaveBeenCalled();
  });

  it("starts catch-up classification after preliminary history work consumes part of the envelope", async () => {
    const message = {
      id: "message-1",
      threadId: "thread-1",
      labelIds: ["INBOX"],
    };
    vi.spyOn(Date, "now").mockReturnValue(1_001);
    mocks.partition.mockResolvedValue({
      accepted: [message],
      excluded: [],
      policy: { mode: "AllExcept", labelIds: [] },
    });
    mocks.ensureLabels.mockResolvedValue(new Map([["billing", "label-1"]]));
    mocks.classify.mockResolvedValue({
      outcome: "classified",
      terminal: true,
    });
    mocks.drainRecon.mockResolvedValue(undefined);

    await expect(
      processGmailMessageRefs({
        orgId: "org-a",
        connectionId: "conn-a",
        historyId: "101",
        messages: [message],
        knownInbox: true,
        // The 240-second maintenance envelope has already spent 1ms reading
        // history. This used to be permanently rejected by a 240s reservation.
        deadlineAtMs: 241_000,
      })
    ).resolves.toEqual({
      classified: 1,
      review: 0,
      skipped: 0,
      failed: 0,
    });
    expect(mocks.classify).toHaveBeenCalledTimes(1);
    expect(mocks.drainRecon).toHaveBeenCalledTimes(1);
  });
});
