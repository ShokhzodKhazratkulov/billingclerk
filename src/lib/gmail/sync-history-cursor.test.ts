import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    gmailConnection: {
      findFirst: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return { tx };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, run: (tx: typeof mocks.tx) => unknown) =>
    run(mocks.tx),
}));

import { advanceGmailHistoryCursor } from "@/lib/gmail/sync";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("advanceGmailHistoryCursor", () => {
  it("uses monotonic CAS and adopts a concurrent higher winner", async () => {
    mocks.tx.gmailConnection.findFirst.mockResolvedValueOnce({
      historyId: "110",
    });
    await expect(
      advanceGmailHistoryCursor({
        orgId: "org-a",
        connectionId: "connection-a",
        expectedHistoryId: "110",
        nextHistoryId: "105",
      })
    ).resolves.toBe("already-current");
    expect(mocks.tx.gmailConnection.updateMany).not.toHaveBeenCalled();

    mocks.tx.gmailConnection.findFirst.mockResolvedValueOnce({
      historyId: "105",
    });
    await expect(
      advanceGmailHistoryCursor({
        orgId: "org-a",
        connectionId: "connection-a",
        expectedHistoryId: "100",
        nextHistoryId: "110",
      })
    ).resolves.toBe("conflict");
    expect(mocks.tx.gmailConnection.updateMany).not.toHaveBeenCalled();

    mocks.tx.gmailConnection.findFirst
      .mockResolvedValueOnce({ historyId: "100" })
      .mockResolvedValueOnce({ historyId: "120" });
    mocks.tx.gmailConnection.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      advanceGmailHistoryCursor({
        orgId: "org-a",
        connectionId: "connection-a",
        expectedHistoryId: "100",
        nextHistoryId: "110",
      })
    ).resolves.toBe("already-current");
    expect(mocks.tx.gmailConnection.updateMany).toHaveBeenCalledWith({
      where: {
        id: "connection-a",
        orgId: "org-a",
        status: "Active",
        historyId: "100",
      },
      data: {
        historyId: "110",
        lastSyncAt: expect.any(Date),
      },
    });
  });
});
